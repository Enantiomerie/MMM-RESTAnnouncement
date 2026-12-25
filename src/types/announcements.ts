export type Priority = "info" | "warning" | "critical";
export type AnnouncementStatus = "active" | "scheduled" | "acknowledged" | "expired";
export type MirrorRegion = "top_bar" | "middle_center" | "lower_third";
export type WorkbenchView = "simulator" | "rest" | "files" | "practices";

export interface Announcement {
  id: string;
  title: string | null;
  message: string;
  source: string | null;
  priority: Priority;
  icon: string;
  startsAt: string | null;
  ttl: number | null;
  expiresAt: string | null;
  requiresAck: boolean;
  ackTimeout: number | null;
  acknowledged: boolean;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  status: AnnouncementStatus;
  remainingSeconds: number | null;
  startsInSeconds: number;
  ackRemainingSeconds: number | null;
}

export interface AnnouncementStats {
  total: number;
  active: number;
  scheduled: number;
  acknowledged: number;
  expired: number;
  criticalActive: number;
}

export interface MirrorConfig {
  routePrefix: string;
  position: MirrorRegion;
  maxVisible: number;
  rotateInterval: number;
  hideAcknowledged: boolean;
  showIcons: boolean;
  showSource: boolean;
  showCountdown: boolean;
  showHeader: boolean;
  hideWhenEmpty: boolean;
  persistenceEnabled: boolean;
  persistenceFile: string;
}

export interface SecurityState {
  authRequired: boolean;
  managedByEnv: boolean;
  routePrefix: string;
}

export interface ModuleFileEntry {
  path: string;
  size: number;
  lines: number;
  content: string;
}

export const DEFAULT_MIRROR_CONFIG: MirrorConfig = {
  routePrefix: "/MMM-RESTAnnouncements/api/v1",
  position: "top_bar",
  maxVisible: 3,
  rotateInterval: 8000,
  hideAcknowledged: true,
  showIcons: true,
  showSource: true,
  showCountdown: true,
  showHeader: true,
  hideWhenEmpty: false,
  persistenceEnabled: true,
  persistenceFile: "data/announcements.json"
};

export const ICON_PRESETS: Array<{ value: string; label: string }> = [
  { value: "fa-solid fa-circle-info", label: "Info" },
  { value: "fa-solid fa-triangle-exclamation", label: "Warnung" },
  { value: "fa-solid fa-circle-exclamation", label: "Kritisch" },
  { value: "fa-solid fa-bell", label: "Glocke" },
  { value: "fa-solid fa-wrench", label: "Wartung" },
  { value: "fa-solid fa-droplet", label: "Wasser / Sensor" },
  { value: "fa-solid fa-box", label: "Paket" },
  { value: "fa-solid fa-calendar-check", label: "Termin" },
  { value: "fa-solid fa-shield-halved", label: "Sicherheit" },
  { value: "fa-solid fa-bolt", label: "Energie / Strom" }
];

export function formatDurationCompact(totalSeconds: number | null): string | null {
  if (totalSeconds === null) {
    return null;
  }
  if (totalSeconds <= 0) {
    return "0s";
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

export function priorityLabelDe(priority: Priority): string {
  switch (priority) {
    case "critical":
      return "Kritisch";
    case "warning":
      return "Warnung";
    default:
      return "Info";
  }
}

export function statusLabelDe(status: AnnouncementStatus): string {
  switch (status) {
    case "active":
      return "Aktiv";
    case "scheduled":
      return "Geplant";
    case "acknowledged":
      return "Quittiert";
    case "expired":
      return "Abgelaufen";
  }
}
