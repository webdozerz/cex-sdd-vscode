import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { specSubmodulePath } from './repoinfo'
import type { TPlansLocation } from './types'

/** Область проекта из профиля: `{ repo, branch, stack, role, submodule }`. */
export interface IAreaProfile {
  /** Имя репозитория, как в remote: по нему расширение узнаёт, в каком репо открыт проект. */
  repo: string
  branch: string | null
  submodule: string | null
}

/** `openspec/.sdd/project.json` спек-репозитория: один профиль на проект. */
export interface IProjectProfile {
  /** Имя плагина проекта в маркетплейсе crypton: `cryptoexch`, `okd`, … */
  project: string | null
  org: string | null
  specRepo: string | null
  areas: Record<string, IAreaProfile>
  jiraProjects: string[]
  /** flow.design профиля: где design.md и plan.md — в кодовом репо (`code`) или в спеке (`spec`). */
  plansLocation: TPlansLocation | null
}

/** Области, пока профиль не прочитан: старый набор CryptoExch. */
export const DEFAULT_AREAS: Record<string, IAreaProfile> = {
  exchange: { repo: 'exchange', branch: 'develop', submodule: null },
  'client-fe': { repo: 'client-frontend-v2', branch: 'develop', submodule: null },
  'admin-fe': { repo: 'admin-frontend-v2', branch: 'develop', submodule: null },
  'qa-tests': { repo: 'qa-tests', branch: 'develop', submodule: null },
}

/** Где искать профиль: корень сабмодуля спек из .gitmodules, затем `openspec/..` и сам корень. */
function profilePath(root: string): string | null {
  const candidates = [
    join(root, specSubmodulePath(root), '.sdd', 'project.json'),
    join(root, 'openspec', '..', '.sdd', 'project.json'),
    join(root, '.sdd', 'project.json'),
  ]
  return candidates.find((path) => existsSync(path)) ?? null
}

function areaOf(raw: unknown): IAreaProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const area = raw as Record<string, unknown>
  const repo = typeof area.repo === 'string' ? area.repo : null
  if (!repo) return null
  return {
    repo,
    branch: typeof area.branch === 'string' ? area.branch : null,
    submodule: typeof area.submodule === 'string' ? area.submodule : null,
  }
}

/**
 * Профиль проекта из спек-репозитория. null — профиля нет или он не разбирается:
 * тогда расширение работает со старым набором областей.
 */
export function readProfile(root: string): IProjectProfile | null {
  const path = profilePath(root)
  if (path === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Record<string, unknown>

  const areas: Record<string, IAreaProfile> = {}
  if (data.areas && typeof data.areas === 'object') {
    for (const [name, value] of Object.entries(data.areas as Record<string, unknown>)) {
      const area = areaOf(value)
      if (area) areas[name] = area
    }
  }
  const flow = (data.flow ?? {}) as Record<string, unknown>
  const design = flow.design === 'code' || flow.design === 'spec' ? flow.design : null
  const jira = (data.jira ?? {}) as Record<string, unknown>
  const jiraProjects = Array.isArray(jira.projects) ? jira.projects.filter((p): p is string => typeof p === 'string') : []

  return {
    project: typeof data.project === 'string' ? data.project : null,
    org: typeof data.org === 'string' ? data.org : null,
    specRepo: typeof data.spec_repo === 'string' ? data.spec_repo : null,
    areas: Object.keys(areas).length > 0 ? areas : DEFAULT_AREAS,
    jiraProjects,
    plansLocation: design,
  }
}

/** Области проекта для сопоставления с репозиторием: из профиля, иначе старый набор. */
export function areasOf(profile: IProjectProfile | null): Record<string, IAreaProfile> {
  return profile && Object.keys(profile.areas).length > 0 ? profile.areas : DEFAULT_AREAS
}

/** Имя репозитория из remote или имени каталога: последний сегмент без `.git`. */
export function normalizeRepoHint(hint: string | null | undefined): string | null {
  if (!hint) return null
  const clean = hint.trim().replace(/\.git$/, '').replace(/[\\/]+$/, '')
  const segment = clean.split(/[\\/:]/).filter(Boolean).pop()
  return segment ? segment.toLowerCase() : null
}

/**
 * Область проекта по подсказкам (remote origin, имя каталога). Сначала точное совпадение
 * с именем области или репозитория, потом вхождение: `client-frontend-v2` ↔ `client-fe`.
 */
export function detectArea(areas: Record<string, IAreaProfile>, hints: Array<string | null | undefined>): string | null {
  const names = hints.map(normalizeRepoHint).filter((hint): hint is string => hint !== null)
  if (names.length === 0) return null
  const candidates = Object.entries(areas).flatMap(([name, area]) =>
    [name, area.repo, area.repo.replace(/-v\d+$/, '')].map((candidate) => ({ name, candidate: candidate.toLowerCase() })),
  )

  for (const hint of names) {
    const exact = candidates.find(({ candidate }) => candidate === hint)
    if (exact) return exact.name
  }
  for (const hint of names) {
    if (hint.length < 4) continue
    const partial = candidates.find(({ candidate }) => hint.includes(candidate) || candidate.includes(hint))
    if (partial) return partial.name
  }
  return null
}
