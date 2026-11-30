import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const CORE_PLUGIN = 'sdd'
export const MARKETPLACE_NAME = 'crypton'
export const PLUGIN_ID = `${CORE_PLUGIN}@${MARKETPLACE_NAME}`
export const MARKETPLACE_SOURCE = 'CryptonStudio/AI-Marketplace'
/** Команды ядра: /sdd:apply, /sdd:spec-gap, /sdd:spec-update. */
export const COMMAND_PREFIX = `/${CORE_PLUGIN}:`

/** Первая версия ядра sdd с командами /sdd:apply, /sdd:spec-gap и /sdd:spec-update. */
export const MIN_PLUGIN_VERSION = '1.0.0'

export type TPluginState =
  /** Установлен, включён, версия не ниже минимальной и не старше маркетплейса. */
  | 'ok'
  | 'missing'
  | 'disabled'
  | 'outdated'
  /** Ядро на месте, а плагина проекта из профиля (.sdd/project.json) нет: нет скиллов репозиториев. */
  | 'project-missing'
  /** Состояние не удалось прочитать: ничего не блокируем. */
  | 'unknown'

/** Плагин проекта из профиля: в нём скиллы репозиториев, ядро sdd ставится его зависимостью. */
export interface IProjectPluginStatus {
  name: string
  installed: boolean
  /** Команды установки; пусто, если плагин проекта уже стоит. */
  commands: string[]
}

export interface IPluginStatus {
  state: TPluginState
  version: string | null
  /** Команды, которые приводят плагин в порядок; пусто для ok и unknown. */
  commands: string[]
  /** Установка не пользовательская (project, local): в этом проекте действует она, а не установка для пользователя. */
  scope?: string
  project?: IProjectPluginStatus
}

export const PLUGIN_OK: IPluginStatus = { state: 'ok', version: null, commands: [] }

const BROKEN = Symbol('broken')

/** Содержимое JSON-файла; undefined — файла нет; BROKEN — файл есть, но не разбирается. */
function readJson(path: string): unknown {
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return BROKEN
  }
}

/** Сравнение версий вида 0.6.0; нечисловые части считаются нулями. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string): number[] => version.split(/[.-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0)
  const [left, right] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Значение `enabledPlugins[id]` в файле настроек: true, false или undefined (не упомянут).
 * Проектные настройки перекрывают пользовательские, поэтому читаем от общих к частным.
 */
function enabledIn(path: string, id: string): boolean | undefined {
  const raw = readJson(path)
  const settings = raw === BROKEN ? undefined : (raw as { enabledPlugins?: Record<string, unknown> } | undefined)
  const value = settings?.enabledPlugins?.[id]
  return typeof value === 'boolean' ? value : undefined
}

function enabledState(home: string, projectRoot: string, id: string): boolean | undefined {
  return [
    join(home, '.claude', 'settings.json'),
    join(projectRoot, '.claude', 'settings.json'),
    join(projectRoot, '.claude', 'settings.local.json'),
  ].reduce<boolean | undefined>((current, path) => enabledIn(path, id) ?? current, undefined)
}

interface IInstallEntry {
  scope?: string
  projectPath?: string
  version?: string
}

function samePath(a: string, b: string): boolean {
  return resolve(a).replace(/[\\/]+$/, '') === resolve(b).replace(/[\\/]+$/, '')
}

/**
 * Какая из установок плагина действует в этом проекте — так же, как выбирает сам Claude Code:
 * установка для этого проекта (scope project/local с projectPath), иначе пользовательская,
 * иначе самая свежая из остальных.
 */
export function pickInstallEntry(entries: IInstallEntry[], projectRoot: string): IInstallEntry | undefined {
  return (
    entries.find((entry) => entry.projectPath !== undefined && samePath(entry.projectPath, projectRoot)) ??
    entries.find((entry) => entry.scope === 'user') ??
    [...entries].sort((a, b) => compareVersions(b.version ?? '0', a.version ?? '0'))[0]
  )
}

function installCommands(pluginId: string, marketplaceKnown: boolean): string[] {
  return marketplaceKnown
    ? [`claude plugin install ${pluginId}`]
    : [`claude plugin marketplace add ${MARKETPLACE_SOURCE}`, `claude plugin install ${pluginId}`]
}

function entryVersion(entry: IInstallEntry | undefined): string | null {
  return entry && typeof entry.version === 'string' ? entry.version : null
}

/** Версия плагина в локальной копии маркетплейса: что можно поставить прямо сейчас, без сети. */
function marketplaceVersion(home: string, name: string): string | null {
  const path = join(
    home,
    '.claude',
    'plugins',
    'marketplaces',
    MARKETPLACE_NAME,
    'plugins',
    name,
    '.claude-plugin',
    'plugin.json',
  )
  const raw = readJson(path)
  if (!raw || raw === BROKEN) return null
  const version = (raw as { version?: unknown }).version
  return typeof version === 'string' ? version : null
}

/**
 * Состояние плагинов по файлам Claude Code: `~/.claude/plugins/installed_plugins.json`,
 * `known_marketplaces.json`, локальная копия маркетплейса и `enabledPlugins` в настройках.
 * Проверяются ядро sdd и, если известен профиль, плагин проекта (`cryptoexch`, `okd`, …).
 * Запуск CLI не нужен: в VS Code `claude` может отсутствовать в PATH.
 */
export function readPluginStatus(home: string, projectRoot: string, projectPlugin: string | null = null): IPluginStatus {
  const pluginsDir = join(home, '.claude', 'plugins')
  const installedRaw = readJson(join(pluginsDir, 'installed_plugins.json'))
  const knownRaw = readJson(join(pluginsDir, 'known_marketplaces.json'))

  // Файл есть, но не разбирается (формат мог измениться): не гадаем и ничего не блокируем.
  if (installedRaw === BROKEN || knownRaw === BROKEN) return { state: 'unknown', version: null, commands: [] }

  // Файлов нет совсем — плагины ещё ни разу не ставились: значит, и sdd нет.
  const installed = installedRaw as { plugins?: Record<string, IInstallEntry[]> } | undefined
  const known = knownRaw as Record<string, unknown> | undefined
  const marketplaceKnown = Boolean(known && MARKETPLACE_NAME in known)

  const coreEntry = pickInstallEntry(installed?.plugins?.[PLUGIN_ID] ?? [], projectRoot)
  const projectId = projectPlugin ? `${projectPlugin}@${MARKETPLACE_NAME}` : null
  const projectEntry = projectId ? pickInstallEntry(installed?.plugins?.[projectId] ?? [], projectRoot) : undefined
  const project: IProjectPluginStatus | undefined = projectId
    ? {
        name: projectPlugin as string,
        installed: projectEntry !== undefined,
        commands: projectEntry ? [] : installCommands(projectId, marketplaceKnown),
      }
    : undefined
  const withProject = (status: Omit<IPluginStatus, 'project'>): IPluginStatus => (project ? { ...status, project } : status)

  // Плагин проекта тянет ядро и модули стека как зависимости: ставить его одной командой.
  if (!coreEntry && !projectEntry) {
    const target = projectId ?? PLUGIN_ID
    return withProject({ state: 'missing', version: null, commands: installCommands(target, marketplaceKnown) })
  }
  if (!coreEntry) {
    return withProject({ state: 'missing', version: null, commands: installCommands(PLUGIN_ID, marketplaceKnown) })
  }
  if (project && !projectEntry && projectId) {
    return withProject({ state: 'project-missing', version: entryVersion(coreEntry), commands: installCommands(projectId, marketplaceKnown) })
  }

  const version = entryVersion(coreEntry)
  const disabledId =
    projectId && enabledState(home, projectRoot, projectId) === false
      ? projectId
      : enabledState(home, projectRoot, PLUGIN_ID) === false
        ? PLUGIN_ID
        : null
  if (disabledId) return withProject({ state: 'disabled', version, commands: [`claude plugin enable ${disabledId}`] })

  const available = marketplaceVersion(home, CORE_PLUGIN)
  const projectAvailable = projectPlugin ? marketplaceVersion(home, projectPlugin) : null
  const projectOutdated =
    projectEntry !== undefined &&
    projectAvailable !== null &&
    compareVersions(entryVersion(projectEntry) ?? '0', projectAvailable) < 0
  const outdated =
    (version !== null && compareVersions(version, MIN_PLUGIN_VERSION) < 0) ||
    (available !== null && version !== null && compareVersions(version, available) < 0) ||
    projectOutdated

  if (outdated) {
    // Обновление без --scope трогает только установку для пользователя, а установка проекта остаётся старой.
    const target = projectOutdated && projectId ? projectId : PLUGIN_ID
    const targetEntry = projectOutdated ? projectEntry : coreEntry
    const scope = targetEntry?.scope && targetEntry.scope !== 'user' ? targetEntry.scope : undefined
    return withProject({
      state: 'outdated',
      version,
      commands: [
        `claude plugin marketplace update ${MARKETPLACE_NAME}`,
        `claude plugin update ${target}${scope ? ` --scope ${scope}` : ''}`,
      ],
      ...(scope ? { scope } : {}),
    })
  }
  return withProject({ state: 'ok', version, commands: [] })
}
