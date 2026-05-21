export type TaskStatus = "queued" | "running" | "done" | "failed";

export interface TaskState {
  id: string;
  label: string;
  status: TaskStatus;
  progress?: { current: number; total: number };
  error?: string;
}

export class TaskStore {
  private tasks: TaskState[];
  private subs = new Set<() => void>();

  constructor(initial: { id: string; label: string }[]) {
    this.tasks = initial.map((t) => ({ id: t.id, label: t.label, status: "queued" }));
  }

  snapshot(): TaskState[] {
    return this.tasks.map((t) => ({ ...t, ...(t.progress ? { progress: { ...t.progress } } : {}) }));
  }

  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }

  setStatus(id: string, status: TaskStatus): void {
    this.patch(id, (t) => { t.status = status; });
  }

  setProgress(id: string, current: number, total: number): void {
    this.patch(id, (t) => { t.status = "running"; t.progress = { current, total }; });
  }

  fail(id: string, error: string): void {
    this.patch(id, (t) => { t.status = "failed"; t.error = error; });
  }

  private patch(id: string, fn: (t: TaskState) => void): void {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    fn(t);
    for (const cb of this.subs) cb();
  }
}
