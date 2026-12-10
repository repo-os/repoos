# Remote Mac evidence incident (#1327)

On 2026-12-09 and 2026-12-10, JaiNotes Mac tasks #0189, #0191, #0201 and
#0203 repeatedly received evidence-only review findings because running-app
screenshots were missing. The task report records a different console account
from the SSH runner, a locked screen, no detected display, and a failed
`screencapture`; Screen Recording authorization would also be needed once a
usable session exists. These are reported observations, not results reproduced
by this change.

A remote SSH login is not proof of a desktop or of permission for a particular
capture process. The documented default is a real desktop for Mac window
behaviour, offscreen renders plus tests for view-level evidence on a headless
Mac, and Simulator capture for iOS. Offscreen evidence must be labelled and
cannot prove real window behaviour. A human must approve any scope change when
the task requires evidence the runner cannot provide. Setup steps and limitations
are in [the runner guide](../user-docs/mac-runner-evidence.md).
