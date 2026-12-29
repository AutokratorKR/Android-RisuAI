import { encode as msgpackEncode, decode as msgpackDecode } from 'msgpackr/index-no-eval';
import * as fflate from 'fflate';
import { v4 as uuidv4 } from 'uuid';
import { DBState, ReloadGUIPointer } from '../stores.svelte';
import { defaultColorScheme, updateColorScheme, updateTextThemeAndCSS, type ColorScheme } from './colorscheme';
import { updateAnimationSpeed } from './animation';
import { updateGuisize } from './guisize';
import { downloadFile } from '../globalApi.svelte';
import { decryptBuffer, encryptBuffer, selectSingleFile, changeFullscreen } from '../util';
import { alertError, alertNormal } from '../alert';
import { language } from 'src/lang';

export interface ThemePreset {
    name: string;
    theme?: string;
    guiHTML?: string;
    customCSS?: string;
    waifuWidth?: number;
    waifuWidth2?: number;
    colorSchemeName?: string;
    colorScheme?: ColorScheme;
    textTheme?: string;
    customTextTheme?: {
        FontColorStandard: string;
        FontColorBold: string;
        FontColorItalic: string;
        FontColorItalicBold: string;
        FontColorQuote1?: string;
        FontColorQuote2?: string;
    };
    font?: string;
    customFont?: string;
    zoomsize?: number;
    lineHeight?: number;
    iconsize?: number;
    textAreaSize?: number;
    textAreaTextSize?: number;
    sideBarSize?: number;
    assetWidth?: number;
    animationSpeed?: number;
    memoryLimitThickness?: number;
    settingsCloseButtonSize?: number;
    showMemoryLimit?: boolean;
    showFirstMessagePages?: boolean;
    hideRealm?: boolean;
    hideAllImages?: boolean;
    showFolderName?: boolean;
    customBackground?: string;
    roundIcons?: boolean;
    textScreenColor?: string | null;
    textBorder?: boolean;
    textScreenRounded?: boolean;
    textScreenBorder?: string | null;
    showSavingIcon?: boolean;
    showPromptComparison?: boolean;
    useChatCopy?: boolean;
    useAdditionalAssetsPreview?: boolean;
    useLegacyGUI?: boolean;
    hideApiKey?: boolean;
    unformatQuotes?: boolean;
    blockquoteStyling?: boolean;
    customQuotes?: boolean;
    customQuotesData?: [string, string, string, string];
    betaMobileGUI?: boolean;
    menuSideBar?: boolean;
    useChatSticker?: boolean;
}

export interface CssPreset {
    id: string;
    name: string;
    css: string;
    guiHTML?: string;
}

function cloneSafe<T>(val: T): T {
    try {
        return safeStructuredClone(val);
    } catch {
        return JSON.parse(JSON.stringify(val));
    }
}

function normalizeThemeValue(theme?: string): string {
    if (!theme || theme === 'standardRisu') return '';
    return theme;
}

export function snapshotCurrentThemePreset(name: string): ThemePreset {
    const db = DBState.db;
    return {
        name,
        theme: normalizeThemeValue(db.theme),
        guiHTML: db.guiHTML ?? '',
        customCSS: db.customCSS ?? '',
        waifuWidth: db.waifuWidth,
        waifuWidth2: db.waifuWidth2,
        colorSchemeName: db.colorSchemeName,
        colorScheme: db.colorScheme ? cloneSafe(db.colorScheme) : undefined,
        textTheme: db.textTheme,
        customTextTheme: db.customTextTheme ? cloneSafe(db.customTextTheme) : undefined,
        font: db.font,
        customFont: db.customFont,
        zoomsize: db.zoomsize,
        lineHeight: db.lineHeight,
        iconsize: db.iconsize,
        textAreaSize: db.textAreaSize,
        textAreaTextSize: db.textAreaTextSize,
        sideBarSize: db.sideBarSize,
        assetWidth: db.assetWidth,
        animationSpeed: db.animationSpeed,
        memoryLimitThickness: db.memoryLimitThickness,
        settingsCloseButtonSize: db.settingsCloseButtonSize,
        showMemoryLimit: db.showMemoryLimit,
        showFirstMessagePages: db.showFirstMessagePages,
        hideRealm: db.hideRealm,
        hideAllImages: db.hideAllImages,
        showFolderName: db.showFolderName,
        customBackground: db.customBackground,
        roundIcons: db.roundIcons,
        textScreenColor: db.textScreenColor,
        textBorder: db.textBorder,
        textScreenRounded: db.textScreenRounded,
        textScreenBorder: db.textScreenBorder,
        showSavingIcon: db.showSavingIcon,
        showPromptComparison: db.showPromptComparison,
        useChatCopy: db.useChatCopy,
        useAdditionalAssetsPreview: db.useAdditionalAssetsPreview,
        useLegacyGUI: db.useLegacyGUI,
        hideApiKey: db.hideApiKey,
        unformatQuotes: db.unformatQuotes,
        blockquoteStyling: db.blockquoteStyling,
        customQuotes: db.customQuotes,
        customQuotesData: db.customQuotesData ? ([...db.customQuotesData] as [string, string, string, string]) : ['"', '"', "'", "'"],
        betaMobileGUI: db.betaMobileGUI,
        menuSideBar: db.menuSideBar,
        useChatSticker: db.useChatSticker,
    };
}

export function applyAllDisplayUpdates() {
    updateColorScheme();
    updateTextThemeAndCSS();
    updateAnimationSpeed();
    updateGuisize();
    ReloadGUIPointer.update((v) => v + 1);
}

export function ensureThemePresetsInitialized() {
    const db = DBState.db;
    if (!Array.isArray(db.themePresets) || db.themePresets.length === 0) {
        db.themePresets = [snapshotCurrentThemePreset('Default')];
        db.themePresetsId = 0;
    }
    if (typeof db.themePresetsId !== 'number' || db.themePresetsId < 0 || db.themePresetsId >= db.themePresets.length) {
        db.themePresetsId = 0;
    }
}

export function saveCurrentToActiveThemePreset() {
    ensureThemePresetsInitialized();
    const db = DBState.db;
    const idx = db.themePresetsId ?? 0;
    const existingName = db.themePresets?.[idx]?.name || 'Default';
    const next = snapshotCurrentThemePreset(existingName);
    const list = [...(db.themePresets ?? [])];
    list[idx] = next;
    db.themePresets = list;
}

export function switchThemePreset(index: number, saveCurrentFirst = true, themeOnly = false) {
    ensureThemePresetsInitialized();
    const db = DBState.db;
    if (saveCurrentFirst) {
        saveCurrentToActiveThemePreset();
    }
    const preset = db.themePresets?.[index];
    if (!preset) return;

    db.themePresetsId = index;
    if (preset.theme !== undefined) db.theme = normalizeThemeValue(preset.theme);
    if (preset.guiHTML !== undefined) db.guiHTML = preset.guiHTML;
    if (preset.customCSS !== undefined) db.customCSS = preset.customCSS;
    if (preset.waifuWidth !== undefined) db.waifuWidth = preset.waifuWidth;
    if (preset.waifuWidth2 !== undefined) db.waifuWidth2 = preset.waifuWidth2;
    if (preset.colorSchemeName !== undefined) db.colorSchemeName = preset.colorSchemeName;
    if (preset.colorScheme !== undefined) db.colorScheme = cloneSafe(preset.colorScheme);

    if (!themeOnly) {
        if (preset.textTheme !== undefined) db.textTheme = preset.textTheme;
        if (preset.customTextTheme !== undefined) db.customTextTheme = cloneSafe(preset.customTextTheme);
        if (preset.font !== undefined) db.font = preset.font;
        if (preset.customFont !== undefined) db.customFont = preset.customFont;
        if (preset.zoomsize !== undefined) db.zoomsize = preset.zoomsize;
        if (preset.lineHeight !== undefined) db.lineHeight = preset.lineHeight;
        if (preset.iconsize !== undefined) db.iconsize = preset.iconsize;
        if (preset.textAreaSize !== undefined) db.textAreaSize = preset.textAreaSize;
        if (preset.textAreaTextSize !== undefined) db.textAreaTextSize = preset.textAreaTextSize;
        if (preset.sideBarSize !== undefined) db.sideBarSize = preset.sideBarSize;
        if (preset.assetWidth !== undefined) db.assetWidth = preset.assetWidth;
        if (preset.animationSpeed !== undefined) db.animationSpeed = preset.animationSpeed;
        if (preset.memoryLimitThickness !== undefined) db.memoryLimitThickness = preset.memoryLimitThickness;
        if (preset.settingsCloseButtonSize !== undefined) db.settingsCloseButtonSize = preset.settingsCloseButtonSize;
        if (preset.showMemoryLimit !== undefined) db.showMemoryLimit = preset.showMemoryLimit;
        if (preset.showFirstMessagePages !== undefined) db.showFirstMessagePages = preset.showFirstMessagePages;
        if (preset.hideRealm !== undefined) db.hideRealm = preset.hideRealm;
        if (preset.hideAllImages !== undefined) db.hideAllImages = preset.hideAllImages;
        if (preset.showFolderName !== undefined) db.showFolderName = preset.showFolderName;
        if (preset.customBackground !== undefined) db.customBackground = preset.customBackground;
        if (preset.roundIcons !== undefined) db.roundIcons = preset.roundIcons;
        if (preset.textScreenColor !== undefined) db.textScreenColor = preset.textScreenColor;
        if (preset.textBorder !== undefined) db.textBorder = preset.textBorder;
        if (preset.textScreenRounded !== undefined) db.textScreenRounded = preset.textScreenRounded;
        if (preset.textScreenBorder !== undefined) db.textScreenBorder = preset.textScreenBorder;
        if (preset.showSavingIcon !== undefined) db.showSavingIcon = preset.showSavingIcon;
        if (preset.showPromptComparison !== undefined) db.showPromptComparison = preset.showPromptComparison;
        if (preset.useChatCopy !== undefined) db.useChatCopy = preset.useChatCopy;
        if (preset.useAdditionalAssetsPreview !== undefined) db.useAdditionalAssetsPreview = preset.useAdditionalAssetsPreview;
        if (preset.useLegacyGUI !== undefined) db.useLegacyGUI = preset.useLegacyGUI;
        if (preset.hideApiKey !== undefined) db.hideApiKey = preset.hideApiKey;
        if (preset.unformatQuotes !== undefined) db.unformatQuotes = preset.unformatQuotes;
        if (preset.blockquoteStyling !== undefined) db.blockquoteStyling = preset.blockquoteStyling;
        if (preset.customQuotes !== undefined) db.customQuotes = preset.customQuotes;
        if (preset.customQuotesData !== undefined) {
            db.customQuotesData = [...preset.customQuotesData] as [string, string, string, string];
        }
        if (preset.betaMobileGUI !== undefined) db.betaMobileGUI = preset.betaMobileGUI;
        if (preset.menuSideBar !== undefined) db.menuSideBar = preset.menuSideBar;
        if (preset.useChatSticker !== undefined) db.useChatSticker = preset.useChatSticker;
    }

    applyAllDisplayUpdates();
}

export function resetDisplayTextFontDefaults() {
    const db = DBState.db;
    db.textTheme = 'standard';
    db.customTextTheme = {
        FontColorStandard: '#f8f8f2',
        FontColorBold: '#f8f8f2',
        FontColorItalic: '#8C8D93',
        FontColorItalicBold: '#8C8D93',
        FontColorQuote1: '#8BE9FD',
        FontColorQuote2: '#FFB86C',
    };
    db.font = 'default';
    db.customFont = '';
    updateTextThemeAndCSS();
    ReloadGUIPointer.update((v) => v + 1);
}

export function resetDisplaySizeDefaults() {
    const db = DBState.db;
    db.zoomsize = 100;
    db.lineHeight = 1.25;
    db.iconsize = 100;
    db.textAreaSize = 0;
    db.textAreaTextSize = 0;
    db.sideBarSize = 0;
    db.assetWidth = -1;
    db.animationSpeed = 0.4;
    db.memoryLimitThickness = 1;
    db.settingsCloseButtonSize = 24;
    updateGuisize();
    updateAnimationSpeed();
    ReloadGUIPointer.update((v) => v + 1);
}

export function resetDisplayOtherDefaults() {
    const db = DBState.db;
    db.fullScreen = false;
    db.showMemoryLimit = false;
    db.showFirstMessagePages = false;
    db.hideRealm = false;
    db.hideAllImages = false;
    db.showFolderName = false;
    db.customBackground = '';
    db.playMessage = false;
    db.playMessageOnTranslateEnd = false;
    db.roundIcons = false;
    db.textScreenColor = null;
    db.textBorder = false;
    db.textScreenRounded = false;
    db.showSavingIcon = false;
    db.showPromptComparison = false;
    db.textScreenBorder = null;
    db.useChatCopy = false;
    db.useAdditionalAssetsPreview = false;
    db.useLegacyGUI = false;
    db.hideApiKey = true;
    db.unformatQuotes = false;
    db.blockquoteStyling = false;
    db.customQuotes = false;
    db.customQuotesData = ['“', '”', '‘', '’'];
    db.betaMobileGUI = false;
    db.menuSideBar = false;
    db.notification = false;
    db.useChatSticker = false;
    void changeFullscreen().catch(() => {});
    ReloadGUIPointer.update((v) => v + 1);
}

export function resetDisplayThemeCssDefaults() {
    const db = DBState.db;
    db.theme = '';
    db.guiHTML = '';
    db.customCSS = '';
    db.waifuWidth = 100;
    db.waifuWidth2 = 100;
    db.colorSchemeName = 'default';
    db.colorScheme = cloneSafe(defaultColorScheme);
    db.customColorScheme = cloneSafe(defaultColorScheme);
    saveCurrentToActiveThemePreset();
    saveCurrentToActiveCssPreset();
    updateColorScheme();
    updateTextThemeAndCSS();
    ReloadGUIPointer.update((v) => v + 1);
}

export function resetAllNonThemeDisplayDefaults() {
    resetDisplayTextFontDefaults();
    resetDisplaySizeDefaults();
    resetDisplayOtherDefaults();
}

export function addThemePreset(name?: string) {
    ensureThemePresetsInitialized();
    saveCurrentToActiveThemePreset();
    const db = DBState.db;
    const list = [...(db.themePresets ?? [])];
    const presetName = name || `Theme Preset ${list.length + 1}`;
    list.push(snapshotCurrentThemePreset(presetName));
    db.themePresets = list;
    db.themePresetsId = list.length - 1;
}

export function duplicateThemePreset(index: number) {
    ensureThemePresetsInitialized();
    saveCurrentToActiveThemePreset();
    const db = DBState.db;
    const list = [...(db.themePresets ?? [])];
    const src = list[index];
    if (!src) return;
    const copy = cloneSafe(src);
    copy.name = `${src.name || 'Theme'} Copy`;
    list.push(copy);
    db.themePresets = list;
}

export function deleteThemePreset(index: number, themeOnly = false): boolean {
    ensureThemePresetsInitialized();
    const db = DBState.db;
    const list = [...(db.themePresets ?? [])];
    if (list.length <= 1) return false;
    list.splice(index, 1);
    db.themePresets = list;
    const curId = db.themePresetsId ?? 0;
    if (index === curId) {
        const nextIdx = Math.min(index, list.length - 1);
        switchThemePreset(nextIdx, false, themeOnly);
    } else if (index < curId) {
        db.themePresetsId = curId - 1;
    }
    return true;
}

export async function exportThemePreset(index: number, format: 'json' | 'risutheme' = 'json') {
    ensureThemePresetsInitialized();
    saveCurrentToActiveThemePreset();
    const src = DBState.db.themePresets?.[index];
    if (!src) return;
    const out = cloneSafe(src);
    out.customBackground = '';
    const safeName = (out.name || 'theme').replace(/[\\/:*?"<>|]/g, '_');

    if (format === 'risutheme') {
        const encrypted = await encryptBuffer(new Uint8Array(msgpackEncode(out)), 'risutheme');
        const container = msgpackEncode({
            presetVersion: 1,
            type: 'theme',
            preset: encrypted,
        });
        const compressed = fflate.compressSync(new Uint8Array(container));
        await downloadFile(`${safeName}_theme.risutheme`, compressed);
    } else {
        await downloadFile(`${safeName}_theme.json`, JSON.stringify(out, null, 2));
    }
    alertNormal(language.successExport);
}

export async function importThemePreset() {
    const file = await selectSingleFile(['json', 'risutheme']);
    if (!file) return;
    try {
        let imported: ThemePreset | null = null;
        if (file.name.toLowerCase().endsWith('.risutheme')) {
            const decompressed = fflate.decompressSync(file.data);
            const outer: any = msgpackDecode(decompressed);
            if (outer?.presetVersion === 1 && outer?.type === 'theme' && outer?.preset) {
                const decrypted = await decryptBuffer(new Uint8Array(outer.preset), 'risutheme');
                imported = msgpackDecode(new Uint8Array(decrypted)) as ThemePreset;
            }
        } else {
            const text = new TextDecoder().decode(file.data);
            imported = JSON.parse(text) as ThemePreset;
        }
        if (!imported || typeof imported !== 'object') {
            alertError('유효하지 않은 테마 프리셋 파일입니다.');
            return;
        }
        ensureThemePresetsInitialized();
        saveCurrentToActiveThemePreset();
        const preset: ThemePreset = {
            ...snapshotCurrentThemePreset(imported.name || file.name.replace(/\.(json|risutheme)$/i, '') || 'Imported Theme'),
            ...imported,
            theme: normalizeThemeValue(imported.theme),
        };
        const list = [...(DBState.db.themePresets ?? []), preset];
        DBState.db.themePresets = list;
        alertNormal(language.successImport);
    } catch (e) {
        alertError(`테마 프리셋 가져오기 실패: ${e}`);
    }
}

// ============================================================================
// Dedicated CSS Presets (independent Custom CSS + optional Custom HTML)
// ============================================================================

export function ensureCssPresetsInitialized() {
    const db = DBState.db;
    if (!Array.isArray(db.cssPresets) || db.cssPresets.length === 0) {
        db.cssPresets = [
            {
                id: uuidv4(),
                name: '기본 CSS',
                css: db.customCSS ?? '',
                guiHTML: db.guiHTML ?? '',
            },
        ];
        db.cssPresetsId = 0;
    }
    if (typeof db.cssPresetsId !== 'number' || db.cssPresetsId < 0 || db.cssPresetsId >= db.cssPresets.length) {
        db.cssPresetsId = 0;
    }
}

export function saveCurrentToActiveCssPreset() {
    ensureCssPresetsInitialized();
    const db = DBState.db;
    const idx = db.cssPresetsId ?? 0;
    const list = [...(db.cssPresets ?? [])];
    const cur = list[idx];
    if (!cur) return;
    list[idx] = {
        ...cur,
        css: db.customCSS ?? '',
        guiHTML: db.guiHTML ?? '',
    };
    db.cssPresets = list;
}

export function switchCssPreset(index: number, saveCurrentFirst = true) {
    ensureCssPresetsInitialized();
    const db = DBState.db;
    if (saveCurrentFirst) {
        saveCurrentToActiveCssPreset();
    }
    const target = db.cssPresets?.[index];
    if (!target) return;

    db.cssPresetsId = index;
    db.customCSS = target.css ?? '';
    if (target.guiHTML !== undefined && db.theme === 'customHTML') {
        db.guiHTML = target.guiHTML;
    }
    // Keep active theme preset synced too if present
    if (Array.isArray(db.themePresets) && db.themePresets[db.themePresetsId ?? 0]) {
        saveCurrentToActiveThemePreset();
    }
    updateTextThemeAndCSS();
    ReloadGUIPointer.update((v) => v + 1);
}

export function addCssPreset(name?: string, initialCss?: string) {
    ensureCssPresetsInitialized();
    saveCurrentToActiveCssPreset();
    const db = DBState.db;
    const list = [...(db.cssPresets ?? [])];
    const newPreset: CssPreset = {
        id: uuidv4(),
        name: name || `CSS 프리셋 ${list.length + 1}`,
        css: initialCss !== undefined ? initialCss : (db.customCSS ?? ''),
        guiHTML: db.guiHTML ?? '',
    };
    list.push(newPreset);
    db.cssPresets = list;
    switchCssPreset(list.length - 1, false);
}

export function duplicateCssPreset(index: number) {
    ensureCssPresetsInitialized();
    saveCurrentToActiveCssPreset();
    const db = DBState.db;
    const list = [...(db.cssPresets ?? [])];
    const src = list[index];
    if (!src) return;
    list.push({
        id: uuidv4(),
        name: `${src.name || 'CSS'} Copy`,
        css: src.css ?? '',
        guiHTML: src.guiHTML ?? '',
    });
    db.cssPresets = list;
}

export function deleteCssPreset(index: number): boolean {
    ensureCssPresetsInitialized();
    const db = DBState.db;
    const list = [...(db.cssPresets ?? [])];
    if (list.length <= 1) return false;
    list.splice(index, 1);
    db.cssPresets = list;
    const curId = db.cssPresetsId ?? 0;
    if (index === curId) {
        const nextIdx = Math.min(index, list.length - 1);
        switchCssPreset(nextIdx, false);
    } else if (index < curId) {
        db.cssPresetsId = curId - 1;
    }
    return true;
}

export async function exportCssPreset(index: number) {
    ensureCssPresetsInitialized();
    saveCurrentToActiveCssPreset();
    const preset = DBState.db.cssPresets?.[index];
    if (!preset) return;
    const safeName = (preset.name || 'custom').replace(/[\\/:*?"<>|]/g, '_');
    await downloadFile(`${safeName}.css`, preset.css ?? '');
    alertNormal(language.successExport);
}

export async function importCssPreset() {
    const file = await selectSingleFile(['css', 'json', 'txt']);
    if (!file) return;
    try {
        const text = new TextDecoder().decode(file.data);
        let name = file.name.replace(/\.(css|json|txt)$/i, '') || 'Imported CSS';
        let css = text;
        let guiHTML: string | undefined = undefined;

        if (file.name.toLowerCase().endsWith('.json')) {
            const parsed = JSON.parse(text);
            if (typeof parsed?.css === 'string') {
                css = parsed.css;
                name = parsed.name || name;
                if (typeof parsed.guiHTML === 'string') guiHTML = parsed.guiHTML;
            } else if (typeof parsed?.customCSS === 'string') {
                css = parsed.customCSS;
                name = parsed.name || name;
                if (typeof parsed.guiHTML === 'string') guiHTML = parsed.guiHTML;
            }
        }

        ensureCssPresetsInitialized();
        saveCurrentToActiveCssPreset();
        const list = [
            ...(DBState.db.cssPresets ?? []),
            {
                id: uuidv4(),
                name,
                css,
                guiHTML,
            },
        ];
        DBState.db.cssPresets = list;
        switchCssPreset(list.length - 1, false);
        alertNormal(language.successImport);
    } catch (e) {
        alertError(`CSS 프리셋 가져오기 실패: ${e}`);
    }
}
