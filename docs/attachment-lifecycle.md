# Attachment lifecycle (#0665)

Attachment bytes are separate from task/input Markdown. Deleting a record is
not the same operation as deleting every copy of its attachments, and there is
currently no general retention service or scheduled orphan collector.

## Deletion and retention

Task deletion removes the task Markdown file (and commits the tracked-file
removal where applicable). It does not remove attachment objects or local
attachment originals. In cloud mode, both the remote object and local mirror
remain. The task's opaque attachment URL is no longer discoverable from the
deleted Markdown, but the object is still addressable if the task record is
restored with its original id and body.

Input deletion removes its Markdown and then calls `removeNamespace`. In
local-only mode this removes the local attachment files immediately. In cloud
mode it attempts to remove that input's remote namespace; the resilient
provider deliberately leaves the local originals in place. The Neon provider
swallows listing/deletion failures, so a failed remote deletion can leave
objects behind. Other inputs' namespaces are not targeted.

There is no grace period or configured retention window. Local-only input
attachments are hard-deleted with the input; task attachments and cloud-mode
input local mirrors are not automatically expired. A successful cloud input
namespace deletion is immediate. Neon deletion behavior is subject to the
provider's backing-store semantics. Restoring an input's Markdown alone
restores no deleted local bytes; a retained cloud object can be read only if
its reference, provider configuration, credentials, and object key still
resolve.

## Orphans and cleanup

There is no scheduled or startup orphan sweep, no parent/reference inventory,
and no automatic cleanup for task deletion. In cloud mode, an input deletion
directly attempts a namespace removal, but this is not a general orphan
collector and does not verify references in other records. A task object left
behind after deletion can therefore persist indefinitely unless an operator
removes it through storage administration or a later explicit cleanup.

The resilient cloud provider's `remove` and `removeNamespace` target only the
remote provider; they do not delete the local mirror. Conversely, local-only
provider removal deletes local files. No claim is made that cloud originals
are eventually cleaned or that a sweep is safe against shared references:
there is currently no such sweep.

## Clone, move, restore, and worktrees

Opaque references contain task id and object name, not a provider URL. Resolving
them still requires the configured provider and its environment credentials.
The local provider's `.attachments` data is gitignored and is not included in a
clone. Neon objects require the new server to have the same provider selection,
credentials, endpoint/bucket, and prefix.

Neon object keys also include a hash of the absolute attachment base directory.
Consequently, a clone at a different path, a moved checkout, and a task
worktree use different object keys: the existing cloud object will not resolve
there merely because the Markdown reference is unchanged. This slice does not
provide a relocation/migration mechanism or guarantee cloud reachability in
those locations. A restored task at the same path can resolve retained task
objects; restoring a deleted input does not recreate its bytes. No local
original is rebuilt from the opaque reference.

In a task worktree, Markdown still contains the same `/api/tasks/<id>/attachments
/<objectName>` route, but the resolver is rooted in that worktree's configured
`work` directory. Since Neon key derivation hashes that absolute directory,
the worktree's cloud lookup is not equivalent to the main checkout's lookup.
Local originals are also filesystem-local and are not copied merely by
checking out a worktree. Cross-worktree cloud access is therefore not promised.

These are current implementation limits, not durability guarantees. In
particular, cloud storage does not make the owning RepoOS server remotely
reachable; retrieval still requires that server to be running and authorized
access to it.

## Evidence

`src/core/attachment-lifecycle.test.ts` exercises task deletion/record restore,
input namespace deletion, preservation of local mirrors, and isolation from
other inputs. `src/core/storage/neon.test.ts` verifies that the generated key
changes for a moved checkout and a worktree, and that keys remain separated by
attachment base. Those tests intentionally document the current absence of
portable path identity and a general orphan sweep; they do not assert either
feature exists.
