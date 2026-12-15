# Security

## Report a vulnerability privately

Use **Security → Report a vulnerability** on the Gauge repository if the button is available. [GitHub's reporting guide](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately) explains who receives the report. If private reporting is unavailable, open an issue asking for a private contact channel. Keep technical details out of that issue.

In the private report, include the affected commit, operating system, entry point, a minimal reproduction with synthetic data, and what could be read, changed or executed. Say whether the problem requires opening a file, running a command or connecting to a service. Keep credentials, unrelated logs and proprietary code out of the report.

## Running Gauge safely

- Run the dashboard as an ordinary user on a trusted computer. Keep it on loopback. Anyone who can reach the server can read local status and obtain a browser session. Do not share it through a tunnel, forwarded port or reverse proxy.
- Use trusted builds of the runtime and its libraries. Review the files and sources you select. A listing, memory estimate or matching checksum alone cannot establish that a model or program is safe.
- Treat generated HTML reports as programs. Open only reports you built or trust. Inspect exported data before sharing it. Reports can include hardware details, filenames, task source and generated edits. Keep raw logs and the contents of `runs/` private.
- Public searches send the query to the selected provider. Keep private repository names, prompts and file paths out of queries.
- Follow the [coding study setup](coding/INSTALL.md) for agent experiments. Keep the isolation checks enabled. If the checks fail, stop the experiment. Generated edits can execute code when graded. Use disposable tasks and keep secrets out of the environment.

For ordinary crashes, inaccurate measurements or unsupported hardware, use a bug report with a small, sanitized example.
