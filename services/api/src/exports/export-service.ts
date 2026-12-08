import { TaskStatus } from "@prisma/client";

export interface ExportFilters {
  projectId?: string;
  status?: TaskStatus;
  assigneeId?: string;
  dateFrom?: string;
  dateTo?: string;
}

function validDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export function parseExportFilters(value: unknown): ExportFilters | null {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const filters = value as Record<string, unknown>;
  if (
    Object.keys(filters).some(
      (field) =>
        !["projectId", "status", "assigneeId", "dateFrom", "dateTo"].includes(
          field,
        ),
    )
  )
    return null;

  const parsed: ExportFilters = {};
  for (const field of ["projectId", "assigneeId"] as const) {
    if (field in filters) {
      const raw = filters[field];
      if (raw === null || raw === "") continue;
      if (typeof raw !== "string" || !raw.trim()) return null;
      parsed[field] = raw.trim();
    }
  }
  if ("status" in filters) {
    const status = Object.values(TaskStatus).find(
      (candidate) => candidate === filters.status,
    );
    if (!status) return null;
    parsed.status = status;
  }
  for (const field of ["dateFrom", "dateTo"] as const) {
    if (field in filters) {
      const raw = filters[field];
      if (raw === null || raw === "") continue;
      if (typeof raw !== "string" || !validDateOnly(raw)) return null;
      parsed[field] = raw;
    }
  }
  if (parsed.dateFrom && parsed.dateTo && parsed.dateFrom > parsed.dateTo)
    return null;
  return parsed;
}

function csvCell(value: unknown): string {
  const text =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function serializeCsv(
  records: Record<string, unknown>[],
  columns: string[],
): string {
  const lines = [
    columns.join(","),
    ...records.map((record) =>
      columns.map((column) => csvCell(record[column])).join(","),
    ),
  ];
  return `${lines.join("\r\n")}\r\n`;
}

export function serializeExport(
  records: Record<string, unknown>[],
  columns: string[],
  format: "CSV" | "JSON",
  type: string,
  filters: ExportFilters,
): string {
  if (format === "JSON") {
    return `${JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        type,
        format,
        filters,
        count: records.length,
        records,
      },
      null,
      2,
    )}\n`;
  }
  return serializeCsv(records, columns);
}
