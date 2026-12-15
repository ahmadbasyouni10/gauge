//! Hardware, model identity and measurements shared by the CLI and desktop.
pub mod catalog;
pub mod checks;
pub mod coding;
pub mod coding_advice;
pub mod compare;
pub mod history;
pub mod index;
pub mod library;
pub mod machine;
pub mod model;
pub mod plan;
pub mod process;
pub mod report;
pub mod session;
pub mod trace;
pub mod verdict;
pub use gauge_sensors as sensors;
pub use gauge_xray as xray;
