export type MediaKind = "image" | "audio" | "video";
export type TriggerType = "single" | "series" | "manual" | "instant";
export type ScheduleStatus = "scheduled" | "playing" | "played" | "skipped" | "disabled";
export type WorkbenchView = "simulator" | "rest" | "files" | "architecture";

export interface MediaAttachment {
  sha256: string;
  ext: string;
  mimeType: string;
  kind: MediaKind;
  sizeBytes: number;
  durationSec: number | null;
  originalName: string | null;
  attachedAt: string;
}

export interface Announcement {
  id: string;
  title: string | null;
  text: string | null;
  scheduledAt: string | null;
  cron: string | null;
  durationSec: number;
  repeatCount: number;
  repeatGapTime: number; // Pause zwischen Wiederholungen in Millisekunden (ms)
  enabled: boolean;
  media: MediaAttachment[];
  lastStatus: ScheduleStatus;
  lastExecutedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleUpcomingEntry {
  announcementId: string;
  title: string;
  text: string | null;
  triggerType: TriggerType;
  dueAt: string | null;
  status: ScheduleStatus;
  repeatCount: number;
  repeatGapTime: number;
  durationSec: number;
  mediaKinds: MediaKind[];
  enabled: boolean;
}

export interface ScheduleHistoryEntry {
  id: string;
  announcementId: string;
  title: string;
  triggerType: TriggerType;
  dueAt: string;
  status: "played" | "skipped";
  reason: string;
  recordedAt: string;
}

export interface ScheduleSnapshot {
  timeZone: string;
  hours: number;
  generatedAt: string;
  activePlayback: {
    playbackId: string;
    announcementId: string;
    trigger: string;
    startedAt: string;
    safetyEndsAt: string;
  } | null;
  upcoming: ScheduleUpcomingEntry[];
  recentHistory: ScheduleHistoryEntry[];
}

export interface PlayEventPayload {
  playbackId: string;
  trigger: string;
  startedAt: string;
  safetyEndsAt: string;
  announcement: Announcement;
}

export interface MirrorDisplayConfig {
  timeZone: string;
  showOverview: boolean;
  overviewLimit: number;
  showCompleted: boolean;
  showSkipped: boolean;
  showDisabled: boolean;
  overlayBlur: boolean;
  monochromeOverview: boolean;
}

export interface AuthStatusState {
  managedByEnv: boolean;
  tokenConfigured: boolean;
  canBootstrap: boolean;
}

export interface ModuleFileEntry {
  path: string;
  size: number;
  lines: number;
  content: string;
}

export const DEFAULT_DISPLAY_CONFIG: MirrorDisplayConfig = {
  timeZone: "Europe/Berlin",
  showOverview: true,
  overviewLimit: 10,
  showCompleted: true,
  showSkipped: true,
  showDisabled: false,
  overlayBlur: true,
  monochromeOverview: false
};

export function formatClipTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatClockTime(iso: string | null, timeZone = "Europe/Berlin"): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("de-DE", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(iso));
  } catch {
    return iso.slice(11, 16);
  }
}

export function statusLabelDe(status: ScheduleStatus): string {
  switch (status) {
    case "playing":
      return "Läuft";
    case "scheduled":
      return "Anstehend";
    case "played":
      return "Abgespielt";
    case "skipped":
      return "Übersprungen";
    case "disabled":
      return "Pausiert";
  }
}
