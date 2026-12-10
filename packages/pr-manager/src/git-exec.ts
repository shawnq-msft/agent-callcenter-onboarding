import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function runGit(
  cwd: string,
  args: string[],
  options?: { allowFailure?: boolean }
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true
    });
    return { stdout: stdout.trimEnd(), stderr: stderr.trimEnd(), exitCode: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
    if (options?.allowFailure) {
      return {
        stdout: String(e.stdout ?? "").trimEnd(),
        stderr: String(e.stderr ?? e.message ?? "").trimEnd(),
        exitCode: typeof e.code === "number" ? e.code : 1
      };
    }
    throw new Error(
      `git ${args.join(" ")} failed in ${cwd}: ${String(e.stderr ?? e.message ?? err)}`
    );
  }
}
