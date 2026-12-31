// THE SHORT REF OF A TASK: what a lane reads in the header of the message that gives it the task, and
// passes back to `mcp__operator__report` and `mcp__operator__task_status`, so a report is linked to
// the task it answers. Shared: the renderer writes it, main and the MCP server resolve it.
//
// IT IS THE START OF THE TASK ID, a random UUID, so it needs no field of its own: a task stored before
// refs existed has one, and a restart, a retry or a move to another lane cannot change it. Eight hex
// digits are 32 random bits. It is resolved only among the tasks of the caller's own project
// (`ArtifactStore.resolveTask`), and two tasks of a project that share one resolve to neither.

const REF_LENGTH = 8

export function taskRef(taskId: string): string {
  return taskId.replace(/[^0-9a-z]/gi, '').slice(0, REF_LENGTH).toLowerCase()
}

/** What a lane passed, without what it may have copied along with it: `task 3f9a2c1d`, `#3f9a2c1d`,
 *  `[task 3f9a2c1d]`. */
export function givenTaskId(given: string): string {
  return given.trim().replace(/^[`"\u0027[(#]+|[`"\u0027\])]+$/g, '').replace(/^task[\s:#]+/i, '').trim()
}

/** The task of `tasks` that `given` names, by its full id or its ref. Undefined when none does, or when
 *  the ref fits more than one. */
export function findTask<T extends { id: string }>(tasks: readonly T[] | undefined, given: string): T | undefined {
  const id = givenTaskId(given)
  if (!tasks || !id) return undefined
  const exact = tasks.find((t) => t.id === id)
  if (exact) return exact
  const byRef = tasks.filter((t) => taskRef(t.id) === id.toLowerCase())
  return byRef.length === 1 ? byRef[0] : undefined
}
