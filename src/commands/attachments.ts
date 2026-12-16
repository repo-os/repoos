import { boardRoot } from "../core/config.js";
import { createRepoOS } from "../core/repoos.js";
import { sweepAllAttachmentOrphans } from "../core/attachment-maintenance.js";
import { c } from "../cli/colors.js";

/** `repoos attachments sweep` — remove cloud namespaces without live parents. */
export function cmdAttachments(argv: string[]): void {
  if (argv.length !== 1 || argv[0] !== "sweep") {
    console.error(c.red("  usage: repoos attachments sweep"));
    process.exitCode = 2;
    return;
  }

  const { root } = boardRoot();
  const { config } = createRepoOS(root);
  const report = sweepAllAttachmentOrphans(config);
  for (const [base, result] of Object.entries(report)) {
    if (result.skippedReason) {
      console.log(`  ${c.yellow("skipped")} ${base}: ${result.skippedReason}`);
    } else {
      console.log(
        `  ${c.green("swept")} ${base}: ${result.removed.length} orphan namespace${result.removed.length === 1 ? "" : "s"} removed`,
      );
    }
  }
}
