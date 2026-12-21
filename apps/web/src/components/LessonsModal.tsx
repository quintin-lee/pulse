import { useEffect } from "preact/hooks";
import type { LessonDef } from "../lessons/catalog";

interface LessonsModalProps {
  open: boolean;
  lessons: readonly LessonDef[];
  completedIds: ReadonlySet<string>;
  activeLessonId: string | null;
  onSelectLesson: (lesson: LessonDef) => void;
  onClose: () => void;
}

export default function LessonsModal({
  open,
  lessons,
  completedIds,
  activeLessonId,
  onSelectLesson,
  onClose,
}: LessonsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const doneCount = lessons.filter((l) => completedIds.has(l.id)).length;
  const pct = lessons.length > 0 ? Math.round((doneCount / lessons.length) * 100) : 0;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="互动闯关课"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card lessons-modal-card">
        <div className="modal-header">
          <div>
            <h3>互动闯关课（已完成 {doneCount}/{lessons.length}）</h3>
            <div className="lessons-progress-track">
              <div className="lessons-progress-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="lessons-grid">
          {lessons.map((lesson) => {
            const done = completedIds.has(lesson.id);
            const active = activeLessonId === lesson.id;
            return (
              <button
                key={lesson.id}
                type="button"
                className={`lesson-card${done ? " is-done" : ""}${active ? " is-active" : ""}`}
                onClick={() => onSelectLesson(lesson)}
              >
                <div className="lesson-card-top">
                  <span className="lesson-order">第 {lesson.order} 关</span>
                  <span className={`lesson-diff diff-${lesson.difficulty}`}>
                    {lesson.difficulty}
                  </span>
                  {done && <span className="lesson-done-badge">已通关 ✓</span>}
                </div>
                <div className="lesson-card-title">{lesson.title}</div>
                <div className="lesson-card-sub">{lesson.subtitle}</div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
