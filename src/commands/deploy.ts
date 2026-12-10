/**
 * `repoos deploy` — built-in auto-deploy runner (#1322).
 */
import { spawn } from "node:child_process";
import { loadConfig } from "../core/config.js";
import { deployRunnerEnabled } from "../core/deploy-targets.js";
import { runDeploy } from "../core/deploy-runner.js";
import { installDeployHooks } from "../core/deploy-hooks.js";
import { c } from "../cli/colors.js";

function usage(): string {
  return `Usage:
  repoos deploy [target]       Run deploy for one target or all targets
  repoos deploy hooks install  Install the reference-transaction git hook
  repoos deploy --background   Detached entry point used by the git hook`;
}

export async function cmdDeploy(args: string[]): Promise<number> {
  if (args[0] === "--help" || args[0] === "-h") {
    console.log(usage());
    return 0;
  }
  if (args[0] === "hooks" && args[1] === "install") {
    const config = loadConfig();
    const hook = await installDeployHooks(config.root);
    console.log(c.green(`Installed deploy hook at ${hook}`));
    return 0;
  }
  const background = args.includes("--background");
  const target = args.find((a) => !a.startsWith("-"));
  const config = loadConfig();
  if (!deployRunnerEnabled(config.deploy)) {
    console.error(
      c.red(
        "Deploy runner is not enabled — set [deploy] enabled = true and add [[deploy.targets]]",
      ),
    );
    return 1;
  }
  if (background) {
    const child = spawn(
      process.execPath,
      [process.argv[1], "deploy", ...(target ? [target] : [])],
      {
        detached: true,
        stdio: "ignore",
        cwd: config.root,
      },
    );
    child.unref();
    return 0;
  }
  const result = await runDeploy({ config, targetName: target });
  if (!result.ok) {
    console.error(c.red(result.output || "deploy failed"));
    return 1;
  }
  if (result.output) console.log(result.output);
  return 0;
}
