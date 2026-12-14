//! zcoops wallet sidecar. See README.md.

pub mod api;
pub mod backend;
pub mod fake;
pub mod journal;
#[cfg(feature = "zingo")]
pub mod zingo;
