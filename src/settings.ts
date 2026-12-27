import type {
  FormulaPanelSectionId,
  FormulaTemplateNode,
  MathEnvironment,
} from "./types";
import {
  flattenFormulaTemplates,
  normalizeFormulaTemplateNodes,
} from "./formulaTemplateModel";
import { isValidChord, isValidKeySequence } from "./keys";
import { validateMathEnvironment } from "./inputValidation";
import { readShortcutCompatibility, type ShortcutCompatibility } from "./shortcutCompatibility";
import { normalizeTikzFontName } from "./tikz/fonts";

export const DEFAULT_MATH_BRACE_NAV_NEXT = "Alt+ArrowRight";
export const DEFAULT_MATH_BRACE_NAV_PREV = "Alt+ArrowLeft";
export const SETTINGS_SCHEMA_VERSION = 11;
export const FORMULA_PANEL_ENVIRONMENT_GROUP_ID = "__math_environments__";
export const DEFAULT_TIKZ_CODE_BLOCK_LANGUAGE = "tikz";
export const DEFAULT_TIKZ_DEBOUNCE_MS = 250;

export type TikzBackendMode = "wasm" | "native" | "auto";

export const DEFAULT_FORMULA_PANEL_GROUP_ORDER = [
  "Structures",
  FORMULA_PANEL_ENVIRONMENT_GROUP_ID,
  "Greek",
  "Operators",
  "Delimiters",
  "Accents",
  "Arrows",
  "Matrices",
  "Fonts",
];
export const DEFAULT_FORMULA_PANEL_SECTION_ORDER: FormulaPanelSectionId[] = [
  "shortcuts",
  "templates",
];

function isValidNavChord(chord: string): boolean {
  return isValidChord(chord);
}

function normalizeNavKey(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return trimmed && isValidNavChord(trimmed) ? trimmed : fallback;
}

export function normalizeChordSetting(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return isValidChord(trimmed) ? trimmed : fallback;
}

export function normalizeSequenceSetting(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return isValidKeySequence(trimmed) ? trimmed : fallback;
}

export const DEFAULT_MATH_ENVIRONMENTS: MathEnvironment[] = [
  { name: "aligned", begin: "\\begin{aligned}", end: "\\end{aligned}" },
  { name: "matrix", begin: "\\begin{matrix}", end: "\\end{matrix}" },
  { name: "cases", begin: "\\begin{cases}", end: "\\end{cases}" },
  { name: "gathered", begin: "\\begin{gathered}", end: "\\end{gathered}" },
];

export interface ObsidianMathChordsSettings {
  schemaVersion: number;
  shortcutCompatibility: ShortcutCompatibility | null;
  enabled: boolean;
  showHintPopup: boolean;
  showInlinePreview: boolean;
  formulaPanelEnabled: boolean;
  formulaExportEnabled: boolean;
  mathBraceNavEnabled: boolean;
  mathBraceNavNextKey: string;
  mathBraceNavPrevKey: string;
  leaderKey: string;
  wrapOutsideMath: boolean;
  smartMathToggle: boolean;
  autoConvertPastedLatexDelimiters: boolean;
  mathEnvWrapEnabled: boolean;
  mathEnvWrapKeys: string;
  tikzRenderingEnabled: boolean;
  tikzLivePreview: boolean;
  tikzCodeBlockLanguage: string;
  tikzBackend: TikzBackendMode;
  tikzDebounceMs: number;
  tikzNativeEnginePath: string;
  tikzCustomFontsEnabled: boolean;
  tikzLatinFont: string;
  tikzSimplifiedChineseFont: string;
  tikzTraditionalChineseFont: string;
  tikzJapaneseFont: string;
  tikzKoreanFont: string;
  mathEnvironments: MathEnvironment[];
  formulaPanelGroupOrder: string[];
  formulaPanelCollapsedGroups: string[];
  formulaPanelSectionOrder: FormulaPanelSectionId[];
  formulaPanelCollapsedSections: FormulaPanelSectionId[];
  formulaPanelTemplates: FormulaTemplateNode[];
  formulaPanelRecentTemplateIds: string[];
  settingsCollapsedManagementSections: string[];
  settingsCollapsedShortcutGroups: string[];
  settingsCollapsedTemplateFolders: string[];
}

export const DEFAULT_SETTINGS: ObsidianMathChordsSettings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  shortcutCompatibility: { mode: null, bindings: [] },
  enabled: true,
  showHintPopup: true,
  showInlinePreview: true,
  formulaPanelEnabled: true,
  formulaExportEnabled: false,
  mathBraceNavEnabled: true,
  mathBraceNavNextKey: DEFAULT_MATH_BRACE_NAV_NEXT,
  mathBraceNavPrevKey: DEFAULT_MATH_BRACE_NAV_PREV,
  leaderKey: "Alt+M",
  wrapOutsideMath: true,
  smartMathToggle: true,
  autoConvertPastedLatexDelimiters: false,
  mathEnvWrapEnabled: true,
  mathEnvWrapKeys: "Shift+E",
  tikzRenderingEnabled: false,
  tikzLivePreview: false,
  tikzCodeBlockLanguage: DEFAULT_TIKZ_CODE_BLOCK_LANGUAGE,
  tikzBackend: "wasm",
  tikzDebounceMs: DEFAULT_TIKZ_DEBOUNCE_MS,
  tikzNativeEnginePath: "",
  tikzCustomFontsEnabled: false,
  tikzLatinFont: "",
  tikzSimplifiedChineseFont: "",
  tikzTraditionalChineseFont: "",
  tikzJapaneseFont: "",
  tikzKoreanFont: "",
  mathEnvironments: DEFAULT_MATH_ENVIRONMENTS.map((env) => ({ ...env })),
  formulaPanelGroupOrder: [...DEFAULT_FORMULA_PANEL_GROUP_ORDER],
  formulaPanelCollapsedGroups: [],
  formulaPanelSectionOrder: [...DEFAULT_FORMULA_PANEL_SECTION_ORDER],
  formulaPanelCollapsedSections: [],
  formulaPanelTemplates: [],
  formulaPanelRecentTemplateIds: [],
  settingsCollapsedManagementSections: [],
  settingsCollapsedShortcutGroups: [],
  settingsCollapsedTemplateFolders: [],
};

function normalizeStringList(raw: unknown, fallback: string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const values = raw
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim());
  return [...new Set(values)];
}

export function normalizeTikzCodeBlockLanguage(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_TIKZ_CODE_BLOCK_LANGUAGE;
  const normalized = raw.trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,31}$/.test(normalized)
    ? normalized
    : DEFAULT_TIKZ_CODE_BLOCK_LANGUAGE;
}

export function normalizeTikzBackend(raw: unknown): TikzBackendMode {
  return raw === "native" || raw === "auto" ? raw : "wasm";
}

export function normalizeTikzDebounceMs(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_TIKZ_DEBOUNCE_MS;
  }
  return Math.min(1_000, Math.max(50, Math.round(raw)));
}

export { normalizeTikzFontName } from "./tikz/fonts";

function normalizeFormulaPanelSectionList(
  raw: unknown,
  fallback: FormulaPanelSectionId[],
): FormulaPanelSectionId[] {
  const values = normalizeStringList(raw, fallback).filter(
    (value): value is FormulaPanelSectionId => value === "shortcuts" || value === "templates",
  );
  return [...values, ...fallback.filter((value) => !values.includes(value))];
}

export function migrateSettingsData(
  data: Record<string, unknown> | null,
): Record<string, unknown> {
  const migrated = { ...(data ?? {}) };
  const savedSchema = typeof migrated.schemaVersion === "number" ? migrated.schemaVersion : 0;
  if (typeof migrated.mathBraceNavEnabled !== "boolean") {
    migrated.mathBraceNavEnabled = migrated.snippetTabStops;
  }
  if (typeof migrated.mathBraceNavNextKey !== "string") {
    migrated.mathBraceNavNextKey = migrated.placeholderNavNextKey;
  }
  if (typeof migrated.mathBraceNavPrevKey !== "string") {
    migrated.mathBraceNavPrevKey = migrated.placeholderNavPrevKey;
  }
  delete migrated.snippetTabStops;
  delete migrated.placeholderNavNextKey;
  delete migrated.placeholderNavPrevKey;
  if (
    savedSchema > 0 &&
    savedSchema < 3 &&
    Array.isArray(migrated.formulaPanelGroupOrder) &&
    !migrated.formulaPanelGroupOrder.includes(FORMULA_PANEL_ENVIRONMENT_GROUP_ID)
  ) {
    const order = migrated.formulaPanelGroupOrder.filter(
      (entry): entry is string => typeof entry === "string",
    );
    const structuresAt = order.indexOf("Structures");
    order.splice(structuresAt >= 0 ? structuresAt + 1 : 0, 0, FORMULA_PANEL_ENVIRONMENT_GROUP_ID);
    migrated.formulaPanelGroupOrder = order;
  }
  if (
    savedSchema > 0 &&
    savedSchema < 9 &&
    migrated.tikzDebounceMs === 120
  ) {
    migrated.tikzDebounceMs = DEFAULT_TIKZ_DEBOUNCE_MS;
  }
  if (
    savedSchema > 0 &&
    savedSchema < 11 &&
    migrated.tikzDebounceMs === 500
  ) {
    migrated.tikzDebounceMs = DEFAULT_TIKZ_DEBOUNCE_MS;
  }
  if (typeof migrated.tikzCustomFontsEnabled !== "boolean") {
    migrated.tikzCustomFontsEnabled = [
      migrated.tikzLatinFont,
      migrated.tikzSimplifiedChineseFont,
      migrated.tikzTraditionalChineseFont,
      migrated.tikzJapaneseFont,
      migrated.tikzKoreanFont,
    ].some((value) => typeof value === "string" && value.trim().length > 0);
  }
  migrated.schemaVersion = SETTINGS_SCHEMA_VERSION;
  return migrated;
}

export function normalizeSettings(data: Record<string, unknown> | null): ObsidianMathChordsSettings {
  const migrated = migrateSettingsData(data);
  const raw = { ...DEFAULT_SETTINGS, ...migrated };

  const savedEnvironments = Array.isArray(migrated.mathEnvironments)
    ? migrated.mathEnvironments
    : null;
  const validSavedEnvironments = savedEnvironments
    ? savedEnvironments
        .map((entry) => validateMathEnvironment(entry))
        .filter((entry): entry is MathEnvironment => entry !== null)
    : null;
  const environments =
    savedEnvironments?.length === 0
      ? []
      : validSavedEnvironments && validSavedEnvironments.length > 0
        ? validSavedEnvironments
        : DEFAULT_MATH_ENVIRONMENTS.map((env) => ({ ...env }));
  const formulaPanelTemplates = normalizeFormulaTemplateNodes(
    raw.formulaPanelTemplates,
  );
  const templateIds = new Set(
    flattenFormulaTemplates(formulaPanelTemplates).map((template) => template.id),
  );

  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    shortcutCompatibility: data === null
      ? { mode: null, bindings: [] }
      : readShortcutCompatibility(migrated.shortcutCompatibility),
    enabled: raw.enabled !== false,
    showHintPopup: raw.showHintPopup !== false,
    showInlinePreview: raw.showInlinePreview !== false,
    formulaPanelEnabled: raw.formulaPanelEnabled !== false,
    formulaExportEnabled: raw.formulaExportEnabled === true,
    mathBraceNavEnabled:
      typeof migrated.mathBraceNavEnabled === "boolean"
        ? migrated.mathBraceNavEnabled
        : DEFAULT_SETTINGS.mathBraceNavEnabled,
    mathBraceNavNextKey: normalizeNavKey(
      raw.mathBraceNavNextKey,
      DEFAULT_MATH_BRACE_NAV_NEXT,
    ),
    mathBraceNavPrevKey: normalizeNavKey(
      raw.mathBraceNavPrevKey,
      DEFAULT_MATH_BRACE_NAV_PREV,
    ),
    leaderKey: normalizeChordSetting(raw.leaderKey, DEFAULT_SETTINGS.leaderKey),
    wrapOutsideMath: raw.wrapOutsideMath !== false,
    smartMathToggle: raw.smartMathToggle !== false,
    autoConvertPastedLatexDelimiters: raw.autoConvertPastedLatexDelimiters === true,
    mathEnvWrapEnabled: raw.mathEnvWrapEnabled !== false,
    mathEnvWrapKeys: normalizeSequenceSetting(
      raw.mathEnvWrapKeys,
      DEFAULT_SETTINGS.mathEnvWrapKeys,
    ),
    tikzRenderingEnabled: raw.tikzRenderingEnabled === true,
    tikzLivePreview: raw.tikzLivePreview === true,
    tikzCodeBlockLanguage: normalizeTikzCodeBlockLanguage(
      raw.tikzCodeBlockLanguage,
    ),
    tikzBackend: normalizeTikzBackend(raw.tikzBackend),
    tikzDebounceMs: normalizeTikzDebounceMs(raw.tikzDebounceMs),
    tikzNativeEnginePath:
      typeof raw.tikzNativeEnginePath === "string"
        ? raw.tikzNativeEnginePath.trim()
        : "",
    tikzCustomFontsEnabled: raw.tikzCustomFontsEnabled === true,
    tikzLatinFont: normalizeTikzFontName(raw.tikzLatinFont),
    tikzSimplifiedChineseFont: normalizeTikzFontName(
      raw.tikzSimplifiedChineseFont,
    ),
    tikzTraditionalChineseFont: normalizeTikzFontName(
      raw.tikzTraditionalChineseFont,
    ),
    tikzJapaneseFont: normalizeTikzFontName(raw.tikzJapaneseFont),
    tikzKoreanFont: normalizeTikzFontName(raw.tikzKoreanFont),
    mathEnvironments: environments,
    formulaPanelGroupOrder: normalizeStringList(
      raw.formulaPanelGroupOrder,
      DEFAULT_SETTINGS.formulaPanelGroupOrder,
    ),
    formulaPanelCollapsedGroups: normalizeStringList(
      raw.formulaPanelCollapsedGroups,
      DEFAULT_SETTINGS.formulaPanelCollapsedGroups,
    ),
    formulaPanelSectionOrder: normalizeFormulaPanelSectionList(
      raw.formulaPanelSectionOrder,
      DEFAULT_SETTINGS.formulaPanelSectionOrder,
    ),
    formulaPanelCollapsedSections: normalizeFormulaPanelSectionList(
      raw.formulaPanelCollapsedSections,
      [],
    ),
    formulaPanelTemplates,
    formulaPanelRecentTemplateIds: normalizeStringList(
      raw.formulaPanelRecentTemplateIds,
      [],
    )
      .filter((id) => templateIds.has(id))
      .slice(0, 12),
    settingsCollapsedManagementSections: normalizeStringList(
      raw.settingsCollapsedManagementSections,
      DEFAULT_SETTINGS.settingsCollapsedManagementSections,
    ).filter((value) => value === "shortcuts" || value === "templates"),
    settingsCollapsedShortcutGroups: normalizeStringList(
      raw.settingsCollapsedShortcutGroups,
      DEFAULT_SETTINGS.settingsCollapsedShortcutGroups,
    ),
    settingsCollapsedTemplateFolders: normalizeStringList(
      raw.settingsCollapsedTemplateFolders,
      DEFAULT_SETTINGS.settingsCollapsedTemplateFolders,
    ),
  };
}
