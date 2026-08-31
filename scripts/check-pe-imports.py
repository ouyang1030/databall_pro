#!/usr/bin/env python3
"""Resolve a PE binary's whole import graph and name what the loader cannot find.

Windows raises STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139) when the loader finds a
DLL but cannot locate one of the functions imported from it. The failure is not
written to the event log, and the process dies before it can report anything
itself, so the only way to name the culprit is to resolve the import graph by
hand:

    python scripts/check-pe-imports.py <binary> [extra search dir ...]

Three things separate this from a single-level `dumpbin /imports` dump, and each
one is a way the fault hides:

  * The walk is recursive. A dependency that resolves perfectly against the
    binary can still fail on its own imports one level down, and the process
    dies exactly the same way. Checking only the binary's direct imports cannot
    see that, which is how a redistributable DLL shipped next to the executable
    gets wrongly cleared: it exports everything asked of *it* while failing to
    find what it needs from the system copies of d3d12.dll or dxgi.dll.
  * Forwarder exports are followed. An export whose address falls inside the
    export directory is not code but a "OTHERDLL.Symbol" string, and the loader
    has to resolve it there instead. A present-but-forwarded name looks fine to
    a naive export-table lookup and still fails at load.
  * Ordinal imports are checked. Import-by-ordinal carries no name, so a
    name-table comparison skips it entirely.

DLLs are looked up the way the loader does for a normal executable: the
directory of the binary first, then any extra directories given, then System32.
Missing api-ms-win-* API sets are reported separately because those are virtual
names resolved through the apiset schema rather than real files.

Each module is analysed defensively: a malformed or unreadable dependency is
recorded and the walk continues, because the interesting failure is usually
somewhere else in the graph and an exception here would hide all of it.
"""

import argparse
import os
import struct
import sys

APISET_PREFIXES = ("api-ms-win-", "ext-ms-win-")
RT_MANIFEST = 24


class Pe:
    def __init__(self, path):
        with open(path, "rb") as handle:
            self.data = handle.read()
        self.path = path
        if self.data[:2] != b"MZ":
            raise ValueError(f"{path}: not a PE file")
        self.pe = struct.unpack_from("<I", self.data, 0x3C)[0]
        if self.data[self.pe : self.pe + 4] != b"PE\0\0":
            raise ValueError(f"{path}: missing PE signature")
        sections = struct.unpack_from("<H", self.data, self.pe + 6)[0]
        opt_size = struct.unpack_from("<H", self.data, self.pe + 20)[0]
        self.opt = self.pe + 24
        magic = struct.unpack_from("<H", self.data, self.opt)[0]
        self.plus = magic == 0x20B
        self.dirs = self.opt + (112 if self.plus else 96)
        table = self.opt + opt_size
        self.sections = []
        for index in range(sections):
            base = table + index * 40
            virtual_size, virtual_address, raw_size, raw_ptr = struct.unpack_from(
                "<IIII", self.data, base + 8
            )
            self.sections.append((virtual_address, virtual_size, raw_ptr, raw_size))

    def directory(self, index):
        return struct.unpack_from("<II", self.data, self.dirs + index * 8)

    def offset(self, rva):
        for virtual_address, virtual_size, raw_ptr, raw_size in self.sections:
            span = max(virtual_size, raw_size)
            if virtual_address <= rva < virtual_address + span:
                return raw_ptr + (rva - virtual_address)
        return None

    def string(self, rva):
        start = self.offset(rva)
        if start is None:
            return None
        end = self.data.index(b"\0", start)
        return self.data[start:end].decode("ascii", "replace")

    def imports(self):
        """Yield (dll name, [symbol names], [ordinals])."""
        rva, _size = self.directory(1)
        if not rva:
            return
        cursor = self.offset(rva)
        if cursor is None:
            return
        width = 8 if self.plus else 4
        mask = 1 << (63 if self.plus else 31)
        while True:
            lookup, _time, _fwd, name_rva, iat = struct.unpack_from(
                "<IIIII", self.data, cursor
            )
            if not name_rva:
                return
            names = []
            ordinals = []
            table = self.offset(lookup or iat)
            if table is not None:
                while True:
                    entry = int.from_bytes(self.data[table : table + width], "little")
                    if entry == 0:
                        break
                    if entry & mask:
                        ordinals.append(entry & 0xFFFF)
                    else:
                        # IMAGE_IMPORT_BY_NAME is a two byte hint followed by
                        # the symbol, so skip the hint.
                        symbol = self.string((entry & 0x7FFFFFFF) + 2)
                        if symbol is not None:
                            names.append(symbol)
                    table += width
            yield self.string(name_rva), names, ordinals
            cursor += 20

    def exports(self):
        """Return ({name: forwarder target or None}, {ordinal, ...}).

        An export whose address falls inside the export directory is a
        forwarder: the "address" is really a "OTHERDLL.Symbol" string the
        loader has to chase into another module.
        """
        rva, size = self.directory(0)
        if not rva:
            return {}, set()
        start = self.offset(rva)
        if start is None:
            return {}, set()
        base, functions, names = struct.unpack_from("<III", self.data, start + 16)
        addresses_rva, names_rva, ordinals_rva = struct.unpack_from(
            "<III", self.data, start + 28
        )

        def forwarder(function_rva):
            if rva <= function_rva < rva + size:
                return self.string(function_rva)
            return None

        addresses = self.offset(addresses_rva)
        by_name = {}
        if addresses is not None and names:
            name_table = self.offset(names_rva)
            ordinal_table = self.offset(ordinals_rva)
            if name_table is not None and ordinal_table is not None:
                for index in range(names):
                    entry = struct.unpack_from("<I", self.data, name_table + 4 * index)[
                        0
                    ]
                    symbol = self.string(entry)
                    if not symbol:
                        continue
                    slot = struct.unpack_from(
                        "<H", self.data, ordinal_table + 2 * index
                    )[0]
                    function_rva = struct.unpack_from(
                        "<I", self.data, addresses + 4 * slot
                    )[0]
                    by_name[symbol] = forwarder(function_rva)

        present = set()
        if addresses is not None:
            for slot in range(functions):
                function_rva = struct.unpack_from(
                    "<I", self.data, addresses + 4 * slot
                )[0]
                if function_rva:
                    present.add(base + slot)
        return by_name, present


    def manifests(self):
        """Yield the RT_MANIFEST resources embedded in the image.

        Which comctl32 a binary gets is decided by this blob and nothing else:
        without a dependency on the Common-Controls v6 assembly the loader
        binds to the System32 v5.82, which does not export the v6-only entry
        points. Reading it back is the only way to confirm a manifest the
        linker was asked to embed actually landed.
        """
        rva, _size = self.directory(2)
        if not rva:
            return
        root = self.offset(rva)
        if root is None:
            return

        def entries(table):
            named, by_id = struct.unpack_from("<HH", self.data, table + 12)
            for index in range(named + by_id):
                key, offset = struct.unpack_from(
                    "<II", self.data, table + 16 + index * 8
                )
                yield key, offset

        for key, offset in entries(root):
            if (key & 0x7FFFFFFF) != RT_MANIFEST or not offset & 0x80000000:
                continue
            for _name, name_offset in entries(root + (offset & 0x7FFFFFFF)):
                if not name_offset & 0x80000000:
                    continue
                for _lang, leaf in entries(root + (name_offset & 0x7FFFFFFF)):
                    if leaf & 0x80000000:
                        continue
                    data_rva, size = struct.unpack_from(
                        "<II", self.data, root + leaf
                    )
                    start = self.offset(data_rva)
                    if start is None:
                        continue
                    yield self.data[start : start + size].decode("utf-8", "replace")


def is_apiset(name):
    return name.lower().startswith(APISET_PREFIXES)


def resolve(name, search):
    for directory in search:
        candidate = os.path.join(directory, name)
        if os.path.isfile(candidate):
            return candidate
    return None


def walk(binary, search, verbose):
    """Breadth-first walk of the static import graph.

    Returns (problems, visited). Every module is guarded so one unreadable
    dependency cannot abort the walk and hide the rest of the graph.
    """
    problems = []
    visited = {}
    queue = [(os.path.abspath(binary), "<root>")]
    seen = {os.path.basename(binary).lower()}

    while queue:
        path, referrer = queue.pop(0)
        name = os.path.basename(path)
        try:
            module = Pe(path)
            entries = list(module.imports())
        except Exception as error:  # noqa: BLE001 - report and keep walking
            visited[name] = "unreadable"
            problems.append(f"{name}: could not parse ({error}) [needed by {referrer}]")
            continue

        broken = 0
        for dll, names, ordinals in entries:
            if not dll:
                continue
            target = resolve(dll, search)
            if target is None:
                if not is_apiset(dll):
                    broken += 1
                    problems.append(f"{name} -> {dll}: DLL not found")
                elif verbose:
                    print(f"  {name} -> {dll}: apiset (resolved by the loader)")
                continue

            try:
                exported, ordinal_set = Pe(target).exports()
            except Exception as error:  # noqa: BLE001
                broken += 1
                problems.append(f"{dll}: could not parse exports ({error})")
                continue

            for symbol in names:
                if symbol not in exported:
                    broken += 1
                    problems.append(f"{name} -> {dll}!{symbol}: not exported")
                elif exported[symbol] and verbose:
                    print(f"  {name} -> {dll}!{symbol} forwards to {exported[symbol]}")
            for ordinal in ordinals:
                if ordinal not in ordinal_set:
                    broken += 1
                    problems.append(f"{name} -> {dll}#{ordinal}: ordinal not exported")

            key = os.path.basename(target).lower()
            if key not in seen:
                seen.add(key)
                queue.append((target, name))

        visited[name] = "ok" if not broken else f"{broken} unresolved"

    return problems, visited


def ask_the_loader(binary, search):
    """Resolve every import through the loader itself, recursively.

    Parsing export tables cannot see through api-ms-win-* API sets, which have
    no file on disk and are redirected by the loader itself. Asking Windows
    directly covers those too, and is the same lookup that fails with
    STATUS_ENTRYPOINT_NOT_FOUND, so it cannot disagree with reality.
    """
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LoadLibraryExW.argtypes = [wintypes.LPCWSTR, wintypes.HANDLE, wintypes.DWORD]
    kernel32.LoadLibraryExW.restype = wintypes.HMODULE
    kernel32.GetProcAddress.argtypes = [wintypes.HMODULE, ctypes.c_char_p]
    kernel32.GetProcAddress.restype = ctypes.c_void_p
    dont_resolve = 0x00000001  # DONT_RESOLVE_DLL_REFERENCES

    print("\n--- what the loader itself resolves ---")
    unresolved = []
    queue = [(os.path.abspath(binary), "<root>")]
    seen = {os.path.basename(binary).lower()}

    while queue:
        path, referrer = queue.pop(0)
        name = os.path.basename(path)
        try:
            entries = list(Pe(path).imports())
        except Exception as error:  # noqa: BLE001
            print(f"{name:44s} unreadable ({error}) [via {referrer}]")
            continue

        for dll, names, ordinals in entries:
            if not dll:
                continue
            # The root is an .exe and cannot be loaded as a library, so every
            # dependency is opened by name and left unresolved: we only want its
            # export table as the loader sees it, not its initialisers.
            handle = kernel32.LoadLibraryExW(dll, None, dont_resolve)
            if not handle:
                print(f"{name} -> {dll:36s} LOAD FAILED err={ctypes.get_last_error()}")
                unresolved.append((name, dll, None))
                continue
            absent = [
                symbol
                for symbol in names
                if not kernel32.GetProcAddress(handle, symbol.encode("ascii"))
            ]
            # Import-by-ordinal is asked for by passing the ordinal itself
            # where a name pointer would go, so the integer has to be cast
            # rather than encoded.
            absent += [
                f"#{ordinal}"
                for ordinal in ordinals
                if not kernel32.GetProcAddress(
                    handle, ctypes.cast(ctypes.c_void_p(ordinal), ctypes.c_char_p)
                )
            ]
            if absent:
                print(f"{name} -> {dll:36s} {len(absent)} MISSING")
                for symbol in absent:
                    print(f"    !! {symbol}")
                    unresolved.append((name, dll, symbol))

            target = resolve(dll, search)
            if target and os.path.basename(target).lower() not in seen:
                seen.add(os.path.basename(target).lower())
                queue.append((target, name))

    if not unresolved:
        print("the loader resolved every import in the graph")
    return unresolved


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary")
    parser.add_argument("search", nargs="*", help="extra directories to search")
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="also print apiset and forwarder resolutions",
    )
    args = parser.parse_args()

    search = [os.path.dirname(os.path.abspath(args.binary))]
    search += args.search
    system_root = os.environ.get("SystemRoot", r"C:\Windows")
    search.append(os.path.join(system_root, "System32"))

    print(f"analysing {args.binary}")
    print(f"search path: {os.pathsep.join(search)}\n")

    # Printed first because it decides which comctl32 everything below is
    # actually resolved against.
    try:
        found = list(Pe(args.binary).manifests())
    except Exception as error:  # noqa: BLE001
        found = []
        print(f"could not read the manifest resource: {error}")
    if not found:
        print("--- embedded manifest: none ---")
    for manifest in found:
        print("--- embedded manifest ---")
        print(manifest.strip())
        if "Microsoft.Windows.Common-Controls" in manifest:
            print(">> declares the Common-Controls v6 dependency")
        else:
            print(">> no Common-Controls dependency declared")
    print()

    problems, visited = walk(args.binary, search, args.verbose)

    print("--- modules in the import graph ---")
    for name in sorted(visited):
        print(f"{name:44s} {visited[name]}")

    unresolved = ask_the_loader(args.binary, search) if sys.platform == "win32" else []

    print()
    if not problems and not unresolved:
        print("every import resolves, including through the loader")
        return 0
    for problem in problems:
        print(f"unresolved: {problem}")
    for referrer, dll, symbol in unresolved:
        target = f"{dll}!{symbol}" if symbol else dll
        print(f"the loader could not resolve: {target} (needed by {referrer})")
    return 1


if __name__ == "__main__":
    sys.exit(main())
