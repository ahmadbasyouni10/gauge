//! Kills a disposable owner process. No engine, model, network or GPU is needed.
use super::*;
use gauge_runner::process::Owned;
use std::{
    env, fs,
    net::{SocketAddr, TcpListener, TcpStream},
    process::{Command, Stdio},
};

const LIMIT: Duration = Duration::from_secs(20);

fn helper(mode: &str, root: &Path) -> Command {
    let mut cmd = Command::new(env::current_exe().unwrap());
    cmd.args([
        "--exact",
        "session::force_quit_tests::process",
        "--ignored",
        "--nocapture",
    ])
    .env("GAUGE_TEST_PROCESS", mode)
    .env("GAUGE_TEST_ROOT", root)
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    cmd
}

#[test]
#[ignore = "helper invoked as a subprocess by the force-quit test"]
fn process() {
    let Ok(mode) = env::var("GAUGE_TEST_PROCESS") else {
        return;
    };
    let root = PathBuf::from(env::var_os("GAUGE_TEST_ROOT").unwrap());
    if mode == "app" {
        let _lease = lease(&root).unwrap();
        let _server = Owned::launch(&mut helper("server", &root)).unwrap();
        thread::sleep(2 * LIMIT);
        return;
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let draft = root.join("draft");
    fs::write(&draft, listener.local_addr().unwrap().to_string()).unwrap();
    fs::rename(draft, root.join("ready")).unwrap();
    thread::sleep(2 * LIMIT);
}

fn wait(mut done: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    while start.elapsed() < LIMIT {
        if done() {
            return true;
        }
        thread::sleep(Duration::from_millis(20));
    }
    false
}

#[test]
fn a_force_quit_ends_the_server_and_frees_the_profile() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let mut app = helper("app", root).spawn()?;
    let ready = root.join("ready");
    let started = wait(|| ready.exists());
    let busy = lease(root).err();
    app.kill()?;
    app.wait()?;
    assert!(started);
    assert!(busy.unwrap().to_string().contains("Another Gauge session"));
    let addr: SocketAddr = fs::read_to_string(ready)?.parse()?;
    assert!(wait(|| TcpStream::connect(addr).is_err()));
    assert!(wait(|| lease(root).is_ok()));
    Ok(())
}
