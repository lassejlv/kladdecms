import { type DragEvent, useCallback, useEffect, useRef, useState } from "react";
import { formatBytes, kindOf, mimeOf, onlyLabels } from "../domain/media";
import { useI18n } from "../i18n/context";
import { ApiError, api, type MediaItem, type MediaKind } from "./api";
import { errorText, isPlanLimit, translatedIssues } from "./errors";

/** One file on its way to the library: a local preview, its progress, or why it failed. */
export interface UploadTask {
  readonly key: string;
  readonly name: string;
  readonly size: number;
  readonly kind: MediaKind | undefined;
  readonly preview: string | null;
  readonly progress: number;
  readonly error: string | null;
  /** The upload hit the workspace's plan limit, so the tile offers an upgrade. */
  readonly limited?: boolean;
}

/**
 * Uploads files one request each, in parallel, and keeps a task per file until it lands. Type, kind
 * and size are checked here first so an obvious mistake fails at once; the API checks them again.
 */
export function useUploads({
  accept,
  maxFileBytes,
  onUploaded,
}: {
  readonly accept?: MediaKind | undefined;
  readonly maxFileBytes?: number | undefined;
  readonly onUploaded: (item: MediaItem) => void;
}) {
  const { t, locale } = useI18n();
  const [tasks, setTasks] = useState<ReadonlyArray<UploadTask>>([]);
  const uploaded = useRef(onUploaded);
  uploaded.current = onUploaded;
  const previews = useRef(new Set<string>());

  useEffect(
    () => () => {
      for (const url of previews.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const patch = (key: string, next: Partial<UploadTask>) =>
    setTasks((current) => current.map((task) => (task.key === key ? { ...task, ...next } : task)));

  const dismiss = useCallback((key: string) => {
    setTasks((current) => {
      const task = current.find((candidate) => candidate.key === key);
      if (task?.preview) {
        URL.revokeObjectURL(task.preview);
        previews.current.delete(task.preview);
      }
      return current.filter((candidate) => candidate.key !== key);
    });
  }, []);

  const start = (files: Iterable<File>) => {
    for (const file of files) {
      const key = crypto.randomUUID();
      const kind = kindOf(mimeOf(file.name, file.type));
      const error = !kind
        ? t("errors.unsupportedType")
        : accept && kind !== accept
          ? t(onlyLabels[accept])
          : maxFileBytes !== undefined && file.size > maxFileBytes
            ? t("media.overLimit", { limit: formatBytes(maxFileBytes, locale) })
            : file.size === 0
              ? t("media.emptyFile")
              : null;
      const preview = kind === "image" && !error ? URL.createObjectURL(file) : null;
      if (preview) previews.current.add(preview);
      setTasks((current) => [...current, { key, name: file.name, size: file.size, kind, preview, progress: 0, error }]);
      if (error) continue;
      api
        .uploadMedia(file, (progress) => patch(key, { progress }))
        .then(
          (item) => {
            dismiss(key);
            uploaded.current(item);
          },
          (reason: unknown) =>
            patch(key, {
              error:
                reason instanceof ApiError
                  ? (translatedIssues(reason, t).body ?? errorText(reason, t))
                  : t("media.uploadFailed"),
              limited: isPlanLimit(reason),
            }),
        );
    }
  };

  return { tasks, start, dismiss };
}

/** Tracks files dragged over an element, so it can show a drop target and take the drop. */
export function useFileDrop(onFiles: (files: ReadonlyArray<File>) => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  return {
    over,
    handlers: {
      onDragEnter: (event: DragEvent) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current++;
        setOver(true);
      },
      onDragOver: (event: DragEvent) => {
        if (hasFiles(event)) event.preventDefault();
      },
      onDragLeave: (event: DragEvent) => {
        if (!hasFiles(event)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      },
      onDrop: (event: DragEvent) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        onFiles([...event.dataTransfer.files]);
      },
    },
  };
}
