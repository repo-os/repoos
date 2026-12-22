# Handoff pass and queued-message race

A successful handoff records the task in `review` and starts the reviewer once
the engineer is no longer running. The pass outcome used to be queued as an
ordinary engineer message. When the engineer had already exited, queued-message
delivery started a fresh engineer turn immediately after the review transition.
That turn could edit the task status back to `active`, so the status hook
cancelled the pending reviewer. The activity log showed a pass, message delivery,
then a same-second bounce to active.

Pass outcomes now stay in the handoff status record and are not queued to the
engineer: after a pass there is no work left for that engineer. Automatic
delivery of other queued messages is also held while a task is in `review`.
The messages remain durable and may be delivered when a later active turn is
explicitly started. Failure and deferral outcomes still use the queue, because
they need an engineer response.

The report draft is intentionally consumed after its immutable engineering
report and both task status updates have succeeded. A repeated handoff request
against the already-finalized review task is idempotent because both task copies
already have `status: review`; it returns success without requiring a stored
report or draft. A new engineering round after review feedback still needs a newly authored draft.
This preserves the retry boundary: an interrupted finalization retains its
draft until all status writes complete, while a completed handoff does not
reuse a stale narrative for later work.

Regression coverage asserts that a passing outcome queues no message, that an
idle runner leaves queued messages parked during review, and that a repeated
handoff against the finalized task succeeds after the draft has been consumed.
