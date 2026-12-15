# Attachment lifecycle (#0665)

Attachment bytes are separate from task/input Markdown. Deleting a record is
not the same operation as deleting every copy of its attachments. There is no
time-based retention service. Cloud orphan inventory is swept after record
deletion, once after the control-plane task index is ready at startup, and every
six hours while the control-plane server runs.

## Deletion and retention

Task deletion removes the task Markdown file (and commits the tracked-file
removal where applicable), then removes its attachment namespace. In local-only
mode this hard-deletes the task's local attachment files. In cloud mode the
namespace removal targets cloud objects while preserving local originals. A
restored task record with its original id and body can still resolve those
local originals when the remote object is gone.

Input deletion removes its Markdown and then calls `removeNamespace`. In
local-only mode this removes the local attachment files immediately. In cloud
mode it attempts to remove that input's remote namespace; the resilient
provider deliberately leaves the local originals in place. The Neon provider
swallows listing/deletion failures, so a failed remote deletion can leave
objects behind. Other inputs' namespaces are not targeted.

There is no grace period or configured retention window. Local-only task and
input attachments are hard-deleted with their record; cloud-mode local mirrors
are not automatically expired. When cloud credentials are missing or the cloud
provider is unavailable, cleanup is a no-op: it preserves the local originals
and cannot delete remote objects. The existing local mirror remains readable
and recovery is possible by restoring the record and reference while that mirror
exists. With an available cloud provider, cleanup targets the remote namespace
and retains local originals. A successful cloud input namespace deletion is
immediate. Neon deletion behavior is subject to the provider's backing-store
semantics. Restoring an input's Markdown alone
restores no deleted local bytes; a retained cloud object can be read only if
its reference, provider configuration, credentials, and object key still
resolve.

## Orphans and cleanup

After a task or input record is deleted, and during each scheduled sweep,
RepoOS lists cloud namespaces for each attachment base, compares them with all
surviving task ids/references or input ids, and deletes namespaces with no
surviving parent. The control-plane server also sweeps after its task index is
ready at startup and every six hours thereafter. Task references from other
Markdown are preserved even if the referenced task record is absent. Each
trigger retries a namespace left behind by a transient failed deletion once
immediately. If listing or deletion keeps failing, the next startup or
six-hour sweep retries it; there is no durable retry queue. Local originals
are never enumerated or removed by the cloud sweep. Lifecycle and Neon tests
cover inventory, orphan removal, retry, and preservation of live namespaces. Before task cleanup,
RepoOS checks other task Markdown for attachment references to that task; if
any remain, it preserves that namespace rather than breaking those references.
Cleanup is scoped to the deleted record id and never deletes another id's
namespace.

The resilient cloud provider's `remove` and `removeNamespace` target only the
remote provider; they do not delete the local mirror. Conversely, local-only
provider removal deletes local files. Neon namespace removal is best-effort:
provider listing/deletion failures are swallowed by the storage interface and
can leave remote objects behind. There is no durable retry queue; persistent
provider failures are retried on the next startup or six-hour sweep.

## Clone, move, restore, and worktrees

Opaque references contain task id and object name, not a provider URL. Resolving
them still requires the configured provider and its environment credentials.
The local provider's `.attachments` data is gitignored and is not included in a
clone. Neon objects require the new server to have the same provider selection,
credentials, endpoint/bucket, and prefix.

Neon object keys use the sorted configured Git remote set and the logical
attachment base (`work` or `inputs`), not the checkout's absolute path. Forks
that keep the upstream as `origin` remain isolated when each fork's own remote
is configured. Repositories without remotes fall back to a path-derived identity
and are not portable. Moving or cloning a repository with the same remotes,
provider configuration, credentials, endpoint/bucket, and prefix therefore
addresses the same cloud objects. Existing objects written under the former path-derived key
remain readable at their original path; they are not automatically discoverable
from a different path unless migrated while the old location or a local original
is available.

Restoring a task after deletion can use the preserved local original in cloud
mode, but local-only deletion removes its bytes. Restoring a deleted input does
not recreate bytes that were removed. No local original is rebuilt from an
opaque reference.

In a task worktree, Markdown contains the same
`/api/tasks/<id>/attachments/<objectName>` route. Its resolver is rooted in
that worktree's own configured `work` directory, but Neon derives the same key
from the shared Git origin and logical base. Cloud-backed reads therefore do
not depend on a path present only in the main checkout. Local originals remain
filesystem-local and are not copied merely by checking out a worktree.

These are current implementation limits, not durability guarantees. In
particular, cloud storage does not make the owning RepoOS server remotely
reachable; retrieval still requires that server to be running and authorized
access to it.

## Evidence

`src/core/attachment-lifecycle.test.ts` exercises task deletion cleanup,
repository snapshot sweeps of task and input namespaces, and
record restore from the retained local mirror, input namespace deletion,
preservation of local mirrors, and isolation from other inputs.
`src/core/storage/neon.test.ts` verifies same-origin clone/worktree key
stability, separation between repositories and attachment bases, and fallback
reads for objects written under the former path-derived key.
