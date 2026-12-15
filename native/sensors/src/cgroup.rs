//! Apply Linux memory limits to the RAM visible to this process. Under WSL
//! the starting figures describe the VM. No Windows host RAM is added.
use std::{
    fs,
    path::{Component, Path},
};

type Ram = (u64, Option<u64>);

pub(super) fn constrain(memory: Ram) -> Ram {
    let Ok(groups) = fs::read_to_string("/proc/self/cgroup") else {
        return memory;
    };
    let Ok(mounts) = fs::read_to_string("/proc/self/mountinfo") else {
        return memory;
    };
    limits(memory, &groups, &mounts)
}

fn limits(mut ram: Ram, groups: &str, mounts: &str) -> Ram {
    // sysinfo 0.37 checks only the root of /sys/fs/cgroup. A systemd
    // scope, container or parent service may impose a smaller limit.
    for line in groups.lines() {
        let mut fields = line.splitn(3, ':');
        let (Some(id), Some(controllers), Some(group)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let (kind, maximum, usage) = if id == "0" && controllers.is_empty() {
            ("cgroup2", "memory.max", "memory.current")
        } else if controllers.split(',').any(|c| c == "memory") {
            ("cgroup", "memory.limit_in_bytes", "memory.usage_in_bytes")
        } else {
            continue;
        };
        for mount in mounts.lines() {
            let Some((left, right)) = mount.split_once(" - ") else {
                continue;
            };
            let mut info = right.split_whitespace();
            if info.next() != Some(kind)
                || (kind == "cgroup"
                    && !info
                        .nth(1)
                        .is_some_and(|opts| opts.split(',').any(|c| c == "memory")))
            {
                continue;
            }
            let mut paths = left.split_whitespace().skip(3);
            let (Some(root), Some(base)) = (paths.next(), paths.next()) else {
                continue;
            };
            let base = base.replace(r"\040", " ").replace(r"\134", "\\");
            let root = root.replace(r"\040", " ").replace(r"\134", "\\");
            let base = Path::new(&base);
            let group = Path::new(group);
            // A private cgroup namespace may report paths relative to a
            // non-root mount. Never follow ".." out of that mount.
            let leaf = group
                .strip_prefix(&root)
                .or_else(|_| group.strip_prefix("/"));
            let Ok(leaf) = leaf else { continue };
            if !base.is_absolute()
                || leaf
                    .components()
                    .any(|c| !matches!(c, Component::Normal(_)))
            {
                continue;
            }
            for path in base
                .join(leaf)
                .ancestors()
                .take_while(|p| p.starts_with(base))
            {
                let limit = match fs::read_to_string(path.join(maximum)) {
                    Ok(value) => value,
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(_) => {
                        ram.1 = None;
                        continue;
                    }
                };
                if limit.trim() == "max" {
                    continue;
                }
                let Ok(limit) = limit.trim().parse::<u64>() else {
                    ram.1 = None;
                    continue;
                };
                ram.0 = ram.0.min(limit);
                let used = fs::read_to_string(path.join(usage))
                    .ok()
                    .and_then(|value| value.trim().parse::<u64>().ok());
                // Conservative headroom. Do not assume the kernel can
                // reclaim charged file pages or extend the budget with swap.
                ram.1 = ram
                    .1
                    .zip(used)
                    .map(|(free, used)| free.min(limit.saturating_sub(used)));
            }
        }
    }
    ram
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_checks_parent_usage_even_with_an_unlimited_child() {
        let dir = tempfile::tempdir().unwrap();
        let parent = dir.path().join("slice");
        let child = parent.join("user:session");
        fs::create_dir_all(&child).unwrap();
        let mounts = format!(
            "25 0 0:22 / {} rw - cgroup2 cgroup rw",
            dir.path().display()
        );
        let group = "0::/slice/user:session";
        fs::write(child.join("memory.max"), "max\n").unwrap();
        fs::write(parent.join("memory.max"), "200\n").unwrap();
        fs::write(parent.join("memory.current"), "175").unwrap();
        assert_eq!(limits((512, Some(320)), group, &mounts), (200, Some(25)));
        assert_eq!(limits((512, Some(10)), group, &mounts), (200, Some(10)));
        fs::write(child.join("memory.max"), "128").unwrap();
        assert_eq!(limits((512, Some(320)), group, &mounts), (128, None));
        fs::write(child.join("memory.current"), "144").unwrap();
        assert_eq!(limits((512, Some(320)), group, &mounts), (128, Some(0)));
    }

    #[test]
    fn v1_mount_is_relative_to_the_container_root() {
        let dir = tempfile::tempdir().unwrap();
        let mounts = format!(
            "25 0 0:22 /docker/a {} rw - cgroup cgroup rw,memory",
            dir.path().display()
        );
        fs::write(dir.path().join("memory.limit_in_bytes"), "512").unwrap();
        fs::write(dir.path().join("memory.usage_in_bytes"), "450").unwrap();
        let host = (1024, Some(900));
        assert_eq!(limits(host, "5:memory:/docker/a", &mounts), (512, Some(62)));
        assert_eq!(limits(host, "4:cpu:/docker/a", &mounts), host);
        assert_eq!(limits(host, "5:memory:/../outside", &mounts), host);
        assert_eq!(limits(host, "", ""), host);
    }
}
