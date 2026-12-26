#!/usr/bin/env python3
"""Resolve the known conflicts between the pinned certificate and mail PRs.

Each PR independently registers one capability next to the same lines. The
combined tree keeps both registrations and nothing else. Any conflict outside
the expected files, or a hunk that no longer looks like a capability list,
fails instead of guessing.

usage: resolve.py scribe|app-scanner|app-scanner-review <checkout>
"""

import re
import subprocess
import sys
from pathlib import Path

HUNK = re.compile(r"<<<<<<< [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n", re.S)


def conflicted(repo: Path) -> set[str]:
    out = subprocess.run(["git", "-C", str(repo), "diff", "--name-only", "--diff-filter=U"],
                         check=True, capture_output=True, text=True).stdout
    return set(out.split())


def resolve(path: Path, choose) -> None:
    text = path.read_text()
    if not HUNK.search(text):
        sys.exit(f"{path}: expected a conflict")
    path.write_text(HUNK.sub(lambda m: choose(m.group(1), m.group(2)), text))
    if path.suffix == ".go":
        subprocess.run(["gofmt", "-w", str(path)], check=True)


def need(cond: bool, what: str) -> None:
    if not cond:
        sys.exit(f"unexpected conflict shape: {what}")


def scribe(repo: Path) -> None:
    need(conflicted(repo) == {"cmd/scribe/main.go"}, f"scribe conflicts {sorted(conflicted(repo))}")

    def registry(ours: str, theirs: str) -> str:
        need('"tls.certificate_chain": tlsClient.Function' in ours and '"mail.capabilities": mailcap.Function' in theirs,
             "cmd/scribe registry")
        return ours.replace('"tcp.exchange"', '"mail.capabilities": mailcap.Function, "tcp.exchange"', 1)

    resolve(repo / "cmd/scribe/main.go", registry)


def app_scanner(repo: Path) -> None:
    want = {"go.mod", "go.sum", "internal/scribe/capabilities.go", "internal/scribe/capabilities_test.go"}
    need(conflicted(repo) == want, f"app-scanner conflicts {sorted(conflicted(repo))}")

    # The fixture's go.work supplies the combined Scribe module, so the
    # require line is irrelevant to the build. Keep #39's and record that no
    # single published pin contains both capabilities.
    def require(ours: str, theirs: str) -> str:
        need("github.com/SiriusScan/scribe " in ours and "github.com/SiriusScan/scribe " in theirs, "go.mod scribe pin")
        return ours

    def union(ours: str, theirs: str) -> str:
        lines: list[str] = []
        for line in (ours + theirs).splitlines(keepends=True):
            if line not in lines:
                lines.append(line)
        return "".join(lines)

    def capabilities(ours: str, theirs: str) -> str:
        if '= "http.patch"' in ours:
            need("CapTLSCertificateChain = tlscap.Name" in ours and 'CapMailCapabilities = "mail.capabilities"' in theirs,
                 "capability names")
            return ours.replace("\tCapTCPExchange ", '\tCapMailCapabilities = "mail.capabilities"\n\tCapTCPExchange ', 1)
        need("CapTLSCertificateChain: tlsFn," in ours and "CapMailCapabilities: MailCapabilities," in theirs, "registry map")
        return ours.replace("\t\tCapTCPExchange:", "\t\tCapMailCapabilities: MailCapabilities,\n\t\tCapTCPExchange:", 1)

    def registered(ours: str, theirs: str) -> str:
        need('"tls.certificate_chain"' in ours and '"mail.capabilities"' in theirs, "registry test")
        return ours.replace('"tcp.exchange"', '"mail.capabilities", "tcp.exchange"', 1)

    resolve(repo / "go.mod", require)
    resolve(repo / "go.sum", union)
    resolve(repo / "internal/scribe/capabilities.go", capabilities)
    resolve(repo / "internal/scribe/capabilities_test.go", registered)

    # Not a textual conflict: each PR raised ExampleFunctions from 7 to 8.
    test = repo / "internal/scribe/capabilities_test.go"
    text = test.read_text()
    need(text.count("fmt.Println(len(Functions(client)))\n\t// Output: 8\n") == 1, "ExampleFunctions count")
    test.write_text(text.replace("fmt.Println(len(Functions(client)))\n\t// Output: 8\n",
                                 "fmt.Println(len(Functions(client)))\n\t// Output: 9\n"))


def app_scanner_review(repo: Path) -> None:
    """app-scanner#36 (per-finding review mapping) onto #33+#39+#41."""
    want = {"go.mod", "go.sum", "internal/scribe/runner.go"}
    need(conflicted(repo) == want, f"app-scanner#36 conflicts {sorted(conflicted(repo))}")

    def require(ours: str, theirs: str) -> str:
        need("github.com/SiriusScan/scribe " in ours and "github.com/SiriusScan/scribe " in theirs, "go.mod scribe pin")
        return ours

    def union(ours: str, theirs: str) -> str:
        lines: list[str] = []
        for line in (ours + theirs).splitlines(keepends=True):
            if line not in lines:
                lines.append(line)
        return "".join(lines)

    # #39 adds Options.TLSCertOptions and #36 adds Options.Now; keep both.
    def options(ours: str, theirs: str) -> str:
        need("TLSCertOptions tlscap.Options" in ours and "Now func() time.Time" in theirs, "runner Options fields")
        return ours + theirs

    resolve(repo / "go.mod", require)
    resolve(repo / "go.sum", union)
    resolve(repo / "internal/scribe/runner.go", options)


if __name__ == "__main__":
    modes = {"scribe": scribe, "app-scanner": app_scanner, "app-scanner-review": app_scanner_review}
    if len(sys.argv) != 3 or sys.argv[1] not in modes:
        sys.exit(__doc__)
    modes[sys.argv[1]](Path(sys.argv[2]))
