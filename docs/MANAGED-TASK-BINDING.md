# Explicit Managed task links

OpenSpec can store an operator-entered BSL Flow task UUID alongside its existing thread binding. In the **Link thread** dialog, enter the exact UUID for the selected change. The plugin records the task UUID together with the project environment, OpenSpec change ID, and planning source ID (local or store).

The field does not discover tasks and does not read controller state. The plugin does not infer a link from a thread, folder name, task title, or matching UUID. A task link is returned only when its recorded environment, change, and planning source still match the containing thread binding. A mismatched or malformed task link is ignored while the ordinary thread binding remains usable.

Relinking a thread to another change or planning source clears the task UUID unless the operator enters it again. Bindings in the same plugin namespace remain compatible. To carry a binding from the legacy `openspec` ID to `openspec-bsl-flow`, follow the [migration guide](MIGRATING-TO-BSL-FLOW.md).

The detail card reads `Status -Format Json` for the exact UUID and the selected code worktree. The controller must resolve to the installed global `~/.agents/skills/1c-task/scripts` path outside the checkout. This requires the separate BSL Flow Managed add-on and PowerShell 7. A missing task is shown from the controller's `blocked` envelope. An unavailable controller leaves the rest of the change card readable. Process output is limited to 1 MiB per call.

For registered tasks with evidence, the card also reads the versioned, read-only `Context -Format Json` contract. It requires the same task UUID and revision in both responses and shows only attempts referenced by `Status.evidence_refs`. Each entry displays the registered stage, outcome, and freshness reported by the controller. If the revision changes during the read or the installed controller lacks `Context`, the status stays visible and the card reports that history is unavailable.

The latest indicated attempt can link to its controller-produced `result.json`. The host validates its location under the same worktree's task and attempt and checks the controller-supplied SHA-256 before offering the link. The card displays only this result receipt, using the standard BB file preview. The BB integration does not use the repository registry's `History` action, which reports planned-task metadata.

The Managed workflow graph uses the installed controller's `Read-BFTask` and `Get-BFRoute` as a separate, bounded, read-only projection. It accepts the route only for the same task UUID and revision as Status. Route order comes from the controller. Attempts and freshness continue to come from Context. A stage such as diagnosis can appear separately when observed outside the regular route. An unavailable or incompatible route projection leaves the known stages visible without presumed transitions.
