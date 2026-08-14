#!/usr/bin/env python3
"""Report imports a PE binary needs that its resolved DLLs do not export.

Windows raises STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139) when the loader finds a
DLL but cannot locate one of the functions imported from it. The failure is not
written to the event log, and the process dies before it can report anything
itself, so the only way to name the culprit is to resolve the import graph by
hand:

    python scripts/check-pe-imports.py <binary> [extra search dir ...]

DLLs are looked up the way the loader does for a normal executable: the
directory of the binary first, then any extra directories given, then System32.
Missing api-ms-win-* API sets are reported separately because those are virtual
names resolved through the apiset schema rather than real files.
"""

import os
import struct
import sys

APISET_PREFIXES = ("api-ms-win-", "ext-ms-win-")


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
        """Yield (dll name, [imported symbol names]). Ordinals are skipped."""
        rva, _size = self.directory(1)
        if not rva:
            return
        cursor = self.offset(rva)
        width = 8 if self.plus else 4
        mask = 1 << (63 if self.plus else 31)
        while True:
            lookup, _time, _fwd, name_rva, _iat = struct.unpack_from(
                "<IIIII", self.data, cursor
            )
            if not name_rva:
                return
            names = []
            table = self.offset(lookup or _iat)
            if table is not None:
                while True:
                    entry = int.from_bytes(self.data[table : table + width], "little")
                    if entry == 0:
                        break
                    if not entry & mask:
                        # IMAGE_IMPORT_BY_NAME is a two byte hint followed by
                        # the symbol, so skip the hint.
                        symbol = self.string((entry & 0x7FFFFFFF) + 2)
                        if symbol is not None:
                            names.append(symbol)
                    table += width
            yield self.string(name_rva), names
            cursor += 20

    def exports(self):
        rva, _size = self.directory(0)
        if not rva:
            return set()
        start = self.offset(rva)
        count = struct.unpack_from("<I", self.data, start + 24)[0]
        names_rva = struct.unpack_from("<I", self.data, start + 32)[0]
        table = self.offset(names_rva)
        found = set()
        for index in range(count):
            entry = struct.unpack_from("<I", self.data, table + 4 * index)[0]
            symbol = self.string(entry)
            if symbol:
                found.add(symbol)
        return found


def resolve(name, search):
    for directory in search:
        candidate = os.path.join(directory, name)
        if os.path.isfile(candidate):
            return candidate
    return None


def ask_the_loader(imports):
    """Resolve every import the way the loader does, via GetProcAddress.

    Parsing export tables cannot see through api-ms-win-* API sets, which have
    no file on disk and are redirected by the loader itself. Asking Windows
    directly covers those too, and is the same lookup that fails with
    STATUS_ENTRYPOINT_NOT_FOUND, so it cannot disagree with reality.
    """
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LoadLibraryW.argtypes = [wintypes.LPCWSTR]
    kernel32.LoadLibraryW.restype = wintypes.HMODULE
    kernel32.GetProcAddress.argtypes = [wintypes.HMODULE, ctypes.c_char_p]
    kernel32.GetProcAddress.restype = ctypes.c_void_p

    print("\n--- what the loader itself resolves ---")
    unresolved = []
    for dll, symbols in imports:
        handle = kernel32.LoadLibraryW(dll)
        if not handle:
            print(f"{dll:40s} LOAD FAILED err={ctypes.get_last_error()}")
            unresolved.append((dll, None))
            continue
        absent = [
            symbol
            for symbol in symbols
            if not kernel32.GetProcAddress(handle, symbol.encode("ascii"))
        ]
        print(f"{dll:40s} {'ok' if not absent else f'{len(absent)} MISSING'}")
        for symbol in absent:
            print(f"    !! {symbol}")
            unresolved.append((dll, symbol))
    return unresolved


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2

    binary = sys.argv[1]
    search = [os.path.dirname(os.path.abspath(binary))]
    search += sys.argv[2:]
    system_root = os.environ.get("SystemRoot", r"C:\Windows")
    search.append(os.path.join(system_root, "System32"))

    print(f"analysing {binary}")
    print(f"search path: {os.pathsep.join(search)}\n")

    imports = list(Pe(binary).imports())
    missing_dlls = []
    missing_symbols = []
    for dll, symbols in imports:
        path = resolve(dll, search)
        if path is None:
            bucket = "apiset" if dll.lower().startswith(APISET_PREFIXES) else "MISSING"
            print(f"{dll:40s} {bucket}")
            if bucket == "MISSING":
                missing_dlls.append(dll)
            continue
        exported = Pe(path).exports()
        absent = [symbol for symbol in symbols if symbol not in exported]
        status = "ok" if not absent else f"{len(absent)} MISSING"
        print(f"{dll:40s} {status:12s} {path}")
        for symbol in absent:
            print(f"    !! {symbol}")
            missing_symbols.append((dll, symbol, path))

    unresolved = ask_the_loader(imports) if sys.platform == "win32" else []

    print()
    if not missing_dlls and not missing_symbols and not unresolved:
        print("every import resolves, including through the loader")
        return 0
    for dll in missing_dlls:
        print(f"unresolved DLL: {dll}")
    for dll, symbol, path in missing_symbols:
        print(f"unresolved import: {dll}!{symbol} (resolved to {path})")
    for dll, symbol in unresolved:
        target = f"{dll}!{symbol}" if symbol else dll
        print(f"the loader could not resolve: {target}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
