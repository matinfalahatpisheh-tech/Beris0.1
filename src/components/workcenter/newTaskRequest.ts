/**
 * The header's «تسک جدید» button lives outside the work centre. It leaves a request here and
 * navigates; the work centre picks the request up when it mounts, or at once if it is already open.
 */
export const NEW_TASK_EVENT = 'beris:new-task';

let pending = false;

export function requestNewTask(): void {
  pending = true;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(NEW_TASK_EVENT));
}

/** True once per request. */
export function consumeNewTaskRequest(): boolean {
  const had = pending;
  pending = false;
  return had;
}
