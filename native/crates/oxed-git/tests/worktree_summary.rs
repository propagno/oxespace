use oxed_git::worktree_diff_summary;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

struct Fixture(PathBuf);

impl Fixture {
    fn new(case: &str) -> Self {
        let root = std::env::temp_dir().join(format!("oxe-summary-{case}-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let fixture = Self(root);
        git(&fixture.0, &["init", "-q", "-b", "main"]);
        git(&fixture.0, &["config", "core.autocrlf", "false"]);
        fixture
    }

    fn commit(&self) {
        git(&self.0, &["add", "-A"]);
        git(&self.0, &["commit", "-qm", "base"]);
    }

    fn assert_fallback(&self) {
        let error = worktree_diff_summary(self.0.to_str().unwrap()).unwrap_err();
        assert!(error.starts_with("worktree_diff_unsupported:"), "{error}");
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "user.name=OXE",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(["-c", "commit.gpgSign=false"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn honors_git_binary_and_deletion_counts_in_linked_worktrees() {
    let repo = Fixture::new("linked");
    fs::write(repo.0.join("gone.txt"), "first\nsecond").unwrap();
    fs::write(repo.0.join("picture.bin"), [0, 5, 8]).unwrap();
    fs::write(repo.0.join("space name.txt"), "one\ntwo\n").unwrap();
    repo.commit();
    let checkout = repo.0.join("linked");
    git(&repo.0, &["worktree", "add", "--detach", "linked", "HEAD"]);
    fs::remove_file(checkout.join("gone.txt")).unwrap();
    fs::write(checkout.join("picture.bin"), [0, 8, 5, 2]).unwrap();
    fs::write(checkout.join("space name.txt"), "one\nchanged\nnew").unwrap();

    let summary = worktree_diff_summary(checkout.to_str().unwrap()).unwrap();
    let mut actual = String::new();
    for file in &summary.files {
        let counts = if file.binary {
            "-\t-".to_owned()
        } else {
            format!("{}\t{}", file.additions, file.deletions)
        };
        actual.push_str(&format!("{counts}\t{}\0", file.path));
    }
    assert_eq!(
        actual,
        git(&checkout, &["diff", "--numstat", "-z", "HEAD", "--"])
    );
    assert_eq!((summary.additions, summary.deletions), (2, 3));
    assert_eq!(summary.files[0].status, "D");
}

#[test]
fn declines_text_marked_binary_by_nested_attributes() {
    let repo = Fixture::new("attributes");
    let nested = repo.0.join("nested");
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join(".gitattributes"), "*.txt -diff\n").unwrap();
    fs::write(nested.join("data.txt"), "before\n").unwrap();
    repo.commit();
    fs::write(nested.join("data.txt"), "changed text\n").unwrap();
    assert_eq!(
        git(&repo.0, &["diff", "--numstat", "-z", "HEAD", "--"]),
        "-\t-\tnested/data.txt\0"
    );
    let error = worktree_diff_summary(repo.0.to_str().unwrap()).unwrap_err();
    assert_eq!(
        error,
        "worktree_diff_unsupported: custom diff or conversion attributes"
    );
}

#[test]
fn declines_unborn_head_and_oversize_tracked_files() {
    let repo = Fixture::new("oversize");
    let root = repo.0.to_str().unwrap();
    assert!(worktree_diff_summary(root).is_err());
    fs::write(repo.0.join("large.txt"), "base\n").unwrap();
    repo.commit();
    fs::write(repo.0.join("large.txt"), vec![b'x'; 2 * 1024 * 1024 + 1]).unwrap();
    assert_eq!(
        git(&repo.0, &["diff", "--numstat", "-z", "HEAD", "--"]),
        "1\t1\tlarge.txt\0"
    );
    let error = worktree_diff_summary(root).unwrap_err();
    assert_eq!(
        error,
        "worktree_diff_unsupported: unsupported file type or size"
    );
}

#[test]
fn bare_carriage_returns_do_not_inflate_git_line_counts() {
    let repo = Fixture::new("cr");
    let path = repo.0.join("progress.txt");
    fs::write(&path, "first\rsecond\rthird\n").unwrap();
    repo.commit();
    fs::write(path, "new first\rnew second\rnew third\n").unwrap();
    assert_eq!(
        git(&repo.0, &["diff", "HEAD", "--numstat", "-z", "--"]),
        "1\t1\tprogress.txt\0"
    );
    match worktree_diff_summary(repo.0.to_str().unwrap()) {
        Ok(summary) => assert_eq!((summary.additions, summary.deletions), (1, 1)),
        Err(error) => assert!(error.starts_with("worktree_diff_unsupported:"), "{error}"),
    }
}

#[test]
fn staged_edits_cannot_be_inferred_from_the_worktree_alone() {
    let repo = Fixture::new("net");
    let path = repo.0.join("tracked.txt");
    fs::write(&path, "base\n").unwrap();
    repo.commit();
    fs::write(&path, "staged\n").unwrap();
    git(&repo.0, &["add", "tracked.txt"]);
    let diff = || git(&repo.0, &["diff", "HEAD", "--numstat", "-z", "-M", "--"]);
    assert_eq!(diff(), "1\t1\ttracked.txt\0");
    repo.assert_fallback();
    fs::write(&path, "staged\nmore\n").unwrap();
    assert_eq!(diff(), "2\t1\ttracked.txt\0");
    repo.assert_fallback();
    // The index is still dirty even when undoing just the worktree edit cancels the net diff.
    fs::write(path, "base\n").unwrap();
    assert_eq!(diff(), "");
    repo.assert_fallback();
}

#[test]
fn delegates_rename_with_both_names_to_git() {
    let repo = Fixture::new("rename");
    fs::write(repo.0.join("old name"), "same\n").unwrap();
    repo.commit();
    git(&repo.0, &["mv", "old name", "new name"]);
    assert_eq!(
        git(
            &repo.0,
            &["diff", "HEAD", "--name-status", "-z", "-M", "--"]
        ),
        "R100\0old name\0new name\0"
    );
    repo.assert_fallback();
}

#[test]
fn unmerged_index_never_looks_like_an_ordinary_edit() {
    let repo = Fixture::new("conflict");
    let path = repo.0.join("file");
    fs::write(&path, "base\n").unwrap();
    repo.commit();
    git(&repo.0, &["checkout", "-qb", "other"]);
    fs::write(&path, "other\n").unwrap();
    repo.commit();
    git(&repo.0, &["checkout", "-q", "main"]);
    fs::write(path, "main\n").unwrap();
    repo.commit();
    let merge = Command::new("git")
        .current_dir(&repo.0)
        .args([
            "-c",
            "user.name=OXE",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(["merge", "--no-commit", "other"])
        .output()
        .unwrap();
    assert_eq!(merge.status.code(), Some(1));
    assert!(git(&repo.0, &["status", "--porcelain=v2"]).starts_with("u UU "));
    repo.assert_fallback();
}

#[test]
fn dirty_submodule_needs_git_even_when_the_gitlink_is_unchanged() {
    let child = Fixture::new("module-child");
    fs::write(child.0.join("inner"), "child\n").unwrap();
    child.commit();
    let parent = Fixture::new("module-parent");
    git(
        &parent.0,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            "--",
            child.0.to_str().unwrap(),
            "module",
        ],
    );
    parent.commit();
    fs::write(parent.0.join("module/inner"), "dirty child\n").unwrap();
    assert_eq!(
        git(&parent.0, &["diff", "HEAD", "--name-status", "-z", "--"]),
        "M\0module\0"
    );
    parent.assert_fallback();
}

#[test]
fn exactly_300_entries_preserve_git_order_and_ignore_rules() {
    let repo = Fixture::new("boundary");
    fs::write(repo.0.join(".gitignore"), "*.tmp\n").unwrap();
    fs::write(repo.0.join("z"), "before\n").unwrap();
    repo.commit();
    fs::write(repo.0.join("z"), "after edit\n").unwrap();
    let nested = repo.0.join("a");
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("ignored.tmp"), "ignored\n").unwrap();
    for index in 0..299 {
        fs::write(nested.join(format!("new {index}")), "added").unwrap();
    }
    let expected = git(
        &repo.0,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    );
    let summary = worktree_diff_summary(repo.0.to_str().unwrap()).unwrap();
    assert_eq!(summary.files.len(), 300);
    assert_eq!((summary.additions, summary.deletions), (300, 1));
    assert_eq!(summary.files[0].path, "z");
    assert!(summary.files[1..]
        .iter()
        .map(|file| file.path.as_str())
        .eq(expected.split_terminator('\0')));
    fs::write(nested.join("over"), "extra\n").unwrap();
    repo.assert_fallback();
}

#[cfg(unix)]
#[test]
fn symlink_changes_never_count_the_target_contents() {
    use std::os::unix::fs::symlink;
    let repo = Fixture::new("symlink");
    git(&repo.0, &["config", "core.symlinks", "true"]);
    fs::write(repo.0.join("one"), "one\n").unwrap();
    fs::write(repo.0.join("two"), "multiple\nlines\n").unwrap();
    let link = repo.0.join("link");
    symlink("one", &link).unwrap();
    repo.commit();
    fs::remove_file(&link).unwrap();
    symlink("two", &link).unwrap();
    assert_eq!(
        git(&repo.0, &["diff", "HEAD", "--numstat", "-z", "--"]),
        "1\t1\tlink\0"
    );
    repo.assert_fallback();
}

#[cfg(unix)]
#[test]
fn executable_bit_change_has_no_line_edits() {
    use std::os::unix::fs::PermissionsExt;
    let repo = Fixture::new("mode");
    git(&repo.0, &["config", "core.filemode", "true"]);
    let path = repo.0.join("script");
    fs::write(&path, "unchanged\n").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    repo.commit();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        git(&repo.0, &["diff", "HEAD", "--numstat", "-z", "--"]),
        "0\t0\tscript\0"
    );
    let summary = worktree_diff_summary(repo.0.to_str().unwrap()).unwrap();
    assert_eq!(summary.files.len(), 1);
    assert_eq!(summary.files[0].status, "M");
    assert_eq!((summary.additions, summary.deletions), (0, 0));
}
