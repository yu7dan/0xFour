import { Icon } from "./UI.js";
import "./ControlMotion.css";

export type ToastTone = "info" | "good" | "warn";

export interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
}

export function ToastStack({
  items,
  dismiss,
}: {
  items: ToastItem[];
  dismiss: (id: number) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="cat-toasts" aria-live="polite" aria-atomic="false">
      {items.map((item) => (
        <div key={item.id} className={"cat-toast cat-toast-" + item.tone} role="status">
          {item.tone === "good" && <span className="cat-toast-cut" aria-hidden />}
          <Icon
            name={
              item.tone === "good"
                ? "circle-check"
                : item.tone === "warn"
                  ? "triangle-alert"
                  : "info"
            }
            size={15}
          />
          <span>{item.text}</span>
          <button type="button" aria-label="关闭提示" onClick={() => dismiss(item.id)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
