// Copyright 2014-2021 The winit contributors
// Copyright 2021-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0

use crate::{
  platform::macos::ActivationPolicy,
  platform_impl::platform::{
    app_state::AppState,
    ffi::{id, BOOL, YES},
  },
};

use objc2::runtime::{
  AnyClass as Class, AnyObject as Object, Bool, ClassBuilder as ClassDecl, Sel,
};
use objc2_foundation::{
  NSArray, NSError, NSString, NSUserActivity, NSUserActivityTypeBrowsingWeb, NSURL,
};
use std::{
  cell::{RefCell, RefMut},
  ffi::{CStr, CString},
  os::raw::c_void,
  sync::Mutex,
  time::Instant,
};

const AUX_DELEGATE_STATE_NAME: &str = "auxState";

pub struct AuxDelegateState {
  /// We store this value in order to be able to defer setting the activation policy until
  /// after the app has finished launching. If the activation policy is set earlier, the
  /// menubar is initially unresponsive on macOS 10.15 for example.
  pub activation_policy: ActivationPolicy,

  /// Whether the application is visible in the dock.
  pub dock_visibility: bool,
  pub last_dock_show: Mutex<Option<Instant>>,

  pub activate_ignoring_other_apps: bool,
}

pub struct AppDelegateClass(pub *const Class);
unsafe impl Send for AppDelegateClass {}
unsafe impl Sync for AppDelegateClass {}

lazy_static! {
  pub static ref APP_DELEGATE_CLASS: AppDelegateClass = unsafe {
    let superclass = class!(NSResponder);
    let mut decl = ClassDecl::new(
      CStr::from_bytes_with_nul(b"TaoAppDelegateParent\0").unwrap(),
      superclass,
    )
    .unwrap();

    decl.add_class_method(sel!(new), new as extern "C" fn(_, _) -> _);
    decl.add_method(sel!(dealloc), dealloc as extern "C" fn(_, _));

    decl.add_method(
      sel!(applicationDidFinishLaunching:),
      did_finish_launching as extern "C" fn(_, _, _),
    );
    decl.add_method(
      sel!(applicationWillTerminate:),
      application_will_terminate as extern "C" fn(_, _, _),
    );
    decl.add_method(
      sel!(application:openURLs:),
      application_open_urls as extern "C" fn(_, _, _, _),
    );
    decl.add_method(
      sel!(application:willContinueUserActivityWithType:),
      application_will_continue_user_activity_with_type as extern "C" fn(_, _, _, _) -> _,
    );
    decl.add_method(
      sel!(application:continueUserActivity:restorationHandler:),
      application_continue_user_activity as extern "C" fn(_, _, _, _, _) -> _,
    );
    decl.add_method(
      sel!(applicationShouldHandleReopen:hasVisibleWindows:),
      application_should_handle_reopen as extern "C" fn(_, _, _, _) -> _,
    );
    decl.add_method(
      sel!(applicationSupportsSecureRestorableState:),
      application_supports_secure_restorable_state as extern "C" fn(_, _, _) -> _,
    );
    decl.add_ivar::<*mut c_void>(&CString::new(AUX_DELEGATE_STATE_NAME).unwrap());

    AppDelegateClass(decl.register())
  };
}

/// Safety: Assumes that Object is an instance of APP_DELEGATE_CLASS
#[allow(deprecated)] // TODO: Use define_class!
pub unsafe fn get_aux_state_mut(this: &Object) -> RefMut<'_, AuxDelegateState> {
  let ptr: *mut c_void = *this.get_ivar(AUX_DELEGATE_STATE_NAME);
  // Watch out that this needs to be the correct type
  (*(ptr as *mut RefCell<AuxDelegateState>)).borrow_mut()
}

extern "C" fn new(class: &Class, _: Sel) -> id {
  #[allow(deprecated)] // TODO: Use define_class!
  unsafe {
    let this: id = msg_send![class, alloc];
    let this: id = msg_send![this, init];
    *(*this).get_mut_ivar(AUX_DELEGATE_STATE_NAME) =
      Box::into_raw(Box::new(RefCell::new(AuxDelegateState {
        activation_policy: ActivationPolicy::Regular,
        activate_ignoring_other_apps: true,
        dock_visibility: true,
        last_dock_show: Mutex::new(None),
      }))) as *mut c_void;
    this
  }
}

extern "C" fn dealloc(this: &Object, _: Sel) {
  #[allow(deprecated)] // TODO: Use define_class!
  unsafe {
    let state_ptr: *mut c_void = *(this.get_ivar(AUX_DELEGATE_STATE_NAME));
    // As soon as the box is constructed it is immediately dropped, releasing the underlying
    // memory
    drop(Box::from_raw(state_ptr as *mut RefCell<AuxDelegateState>));
  }
}

extern "C" fn did_finish_launching(this: &Object, _: Sel, _: id) {
  trace!("Triggered `applicationDidFinishLaunching`");
  AppState::launched(this);
  trace!("Completed `applicationDidFinishLaunching`");
}

// PIDs of the host app's active FFmpeg children, published as `#[no_mangle]`
// `AtomicI32`s by `research_lib::commands::live`. We reference them as extern
// statics so we can signal the camera-capturing processes from inside
// `applicationWillTerminate` — BEFORE AppKit reaches `exit()`, which on
// modern macOS may skip `libc::atexit` handlers entirely and leave the
// camera pinned until logout.
//
// Both roles must be listed. `DBP_FFMPEG_PID` is the recording child and
// `DBP_PREVIEW_PID` the network-stream preview that runs before the user
// commits to a capture; the preview has the same claim on the camera, and
// Cmd+Q is the one shutdown path where nothing else stops it (window close
// and `RunEvent::ExitRequested` both call `LivePreviewManager::force_stop`,
// but Cmd+Q reaches neither). Keep this list in step with
// `commands::live::pid::kill_ffmpeg_on_exit`, which signals the same set.
//
// This coupling is intentional: tao is vendored in-tree specifically for
// this app, so wiring in a host symbol here is safer than hoping atexit
// fires under every Cocoa shutdown path.
extern "C" {
  static DBP_FFMPEG_PID: std::sync::atomic::AtomicI32;
  static DBP_PREVIEW_PID: std::sync::atomic::AtomicI32;
  static DBP_EXPORT_SHUTDOWN: std::sync::atomic::AtomicBool;
  static DBP_EXPORT_WORKERS: std::sync::atomic::AtomicUsize;
}

extern "C" fn application_will_terminate(_: &Object, _: Sel, _: id) {
  trace!("Triggered `applicationWillTerminate`");

  // Signal the live-capture children NOW — before NSApplication reaches
  // exit() and the process image starts being torn down. Keep this
  // signal-safe: an atomic swap and a libc::kill per role. No allocations,
  // no Rust panics.
  //
  // SIGTERM (not SIGKILL): FFmpeg's default signal handler responds to
  // SIGTERM the same way it responds to `q` on stdin — it flushes the
  // current packet, writes the trailing `moov` atom, runs the
  // `+faststart` second pass, then exits. SIGKILL skips all of that
  // and leaves a moov-less MP4 (the symptom that surfaced as
  // "MEDIA_ERR_SRC_NOT_SUPPORTED / code 4" on Cmd+Q paths). We don't
  // wait for FFmpeg to actually finish — the host process exits a
  // moment later and FFmpeg is reparented to launchd / init, which is
  // happy to host it until it cleans up.
  unsafe {
    use std::sync::atomic::Ordering;
    for tracker in [&DBP_FFMPEG_PID, &DBP_PREVIEW_PID] {
      let pid = tracker.swap(0, Ordering::SeqCst);
      if pid > 0 {
        libc::kill(pid, libc::SIGTERM);
      }
    }

    // Range exports own disposable files. Let their workers kill and reap
    // the children and unlink partial results without calling into AppKit.
    DBP_EXPORT_SHUTDOWN.store(true, Ordering::SeqCst);
    for _ in 0..100 {
      if DBP_EXPORT_WORKERS.load(Ordering::SeqCst) == 0 {
        break;
      }
      libc::usleep(10_000);
    }
  }

  // Skip AppState::exit(): calling it triggers ObjC exceptions or Rust panics
  // inside this extern "C" context, causing "quit unexpectedly" on macOS.
  // The app is already terminating, so cleanup here is unnecessary.
}

extern "C" fn application_open_urls(_: &Object, _: Sel, _: id, urls: &NSArray<NSURL>) {
  trace!("Trigger `application:openURLs:`");

  let urls = unsafe {
    (0..urls.count())
      .flat_map(|i| url::Url::parse(&urls.objectAtIndex(i).absoluteString().unwrap().to_string()))
      .collect::<Vec<_>>()
  };
  trace!("Get `application:openURLs:` URLs: {:?}", urls);
  AppState::open_urls(urls);
  trace!("Completed `application:openURLs:`");
}

extern "C" fn application_will_continue_user_activity_with_type(
  _: &Object,
  _: Sel,
  _: id,
  user_activity_type: &NSString,
) -> Bool {
  trace!("Trigger `application:willContinueUserActivityWithType:`");
  let result = unsafe { Bool::new(user_activity_type == NSUserActivityTypeBrowsingWeb) };
  trace!("Completed `application:willContinueUserActivityWithType:`");
  result
}

extern "C" fn application_continue_user_activity(
  _: &Object,
  _: Sel,
  _: id,
  user_activity: &NSUserActivity,
  _restoration_handler: &block2::Block<dyn Fn(*mut NSError)>,
) -> Bool {
  trace!("Trigger `application:continueUserActivity:restorationHandler:`");
  let url = unsafe {
    if user_activity
      .activityType()
      .isEqualToString(NSUserActivityTypeBrowsingWeb)
    {
      match user_activity
        .webpageURL()
        .and_then(|url| url.absoluteString())
        .and_then(|s| Some(s.to_string()))
      {
        None => {
          error!(
              "`application:continueUserActivity:restorationHandler:`: restore webbrowsing activity but url is empty"
            );
          return Bool::new(false);
        }
        Some(url_string) => match url::Url::parse(&url_string) {
          Ok(url) => url,
          Err(err) => {
            error!(
              "`application:continueUserActivity:restorationHandler:`: failed to parse url {err}"
            );
            return Bool::new(false);
          }
        },
      }
    } else {
      return Bool::new(false);
    }
  };

  AppState::open_urls(vec![url]);
  trace!("Completed `application:continueUserActivity:restorationHandler:`");
  return Bool::new(true);
}

extern "C" fn application_should_handle_reopen(
  _: &Object,
  _: Sel,
  _: id,
  has_visible_windows: BOOL,
) -> BOOL {
  trace!("Triggered `applicationShouldHandleReopen`");
  AppState::reopen(has_visible_windows.as_bool());
  trace!("Completed `applicationShouldHandleReopen`");
  has_visible_windows
}

extern "C" fn application_supports_secure_restorable_state(_: &Object, _: Sel, _: id) -> BOOL {
  trace!("Triggered `applicationSupportsSecureRestorableState`");
  trace!("Completed `applicationSupportsSecureRestorableState`");
  YES
}
