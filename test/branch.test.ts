import { describe, expect, it } from 'vitest'

import { buildBranchName, changePrefix, isFixBranch, parseIssueKey, slugFromChange } from '../src/core/branch'
import { DEFAULT_AREAS, areasOf, detectArea, readProfile } from '../src/core/profile'
import { bumpSpecsCommand, initSpecsCommand, specSubmodulePath, verifyCommand } from '../src/core/repoinfo'
import { cleanupProjects, makeProject } from './fixtures'
import { afterEach } from 'vitest'

afterEach(cleanupProjects)

describe('parseIssueKey', () => {
  it.each([
    ['feat/TN-130-limits-form', 'TN-130'],
    ['TN-4521', 'TN-4521'],
    ['fix/ABC-7-buttons', 'ABC-7'],
    ['fix/ui-2-buttons', null],
    ['feat/limits-TN-12', null],
    ['develop', null],
  ])('%s → %s', (branch, expected) => {
    expect(parseIssueKey(branch)).toBe(expected)
  })

  it('возвращает null без ветки', () => {
    expect(parseIssueKey(null)).toBeNull()
  })
})

describe('имена', () => {
  it('префикс и slug change', () => {
    expect(changePrefix('TN-123')).toBe('tn-123-')
    expect(slugFromChange('tn-123-withdraw-limits')).toBe('withdraw-limits')
  })

  it('ветка по правилам процесса, с суффиксом для design PR', () => {
    expect(buildBranchName('TN-130', 'limits-form', false)).toBe('feat/TN-130-limits-form')
    expect(buildBranchName('tn-130', 'limits-form', true)).toBe('feat/TN-130-limits-form-design')
  })

  it('fix-ветки', () => {
    expect(isFixBranch('fix/TN-124-x')).toBe(true)
    expect(isFixBranch('feat/TN-124-x')).toBe(false)
    expect(isFixBranch(null)).toBe(false)
  })
})

describe('detectArea', () => {
  it.each([
    ['git@github.com:CryptoExch/client-frontend-v2.git', 'client-fe'],
    ['https://github.com/CryptoExch/admin-frontend-v2', 'admin-fe'],
    ['https://github.com/CryptoExch/exchange.git', 'exchange'],
    ['/Users/me/work/exchange', 'exchange'],
    ['qa-tests', 'qa-tests'],
    ['https://github.com/CryptoExch/OpenSpec.git', null],
  ])('%s → %s', (hint, expected) => {
    expect(detectArea(DEFAULT_AREAS, [hint])).toBe(expected)
  })

  it('берёт первую подсказку, которая что-то даёт', () => {
    expect(detectArea(DEFAULT_AREAS, [null, 'Rao-Platform-v2', 'client-frontend-v2'])).toBe('client-fe')
  })

  it('короткая подсказка без совпадения ничего не выбирает', () => {
    expect(detectArea(DEFAULT_AREAS, ['fe'])).toBeNull()
  })
})

describe('профиль проекта .sdd/project.json', () => {
  const PROFILE_PATH = 'vendor/openspec/.sdd/project.json'

  const PROJECT = JSON.stringify({
    project: 'cryptoexch',
    org: 'CryptoExch',
    spec_repo: 'OpenSpec',
    jira: { projects: ['SE'], example: 'SE-123' },
    flow: { design: 'code', archive: 'archive' },
    areas: {
      exchange: { repo: 'exchange', branch: 'develop', stack: 'stack-node', role: 'backend' },
      'client-fe': { repo: 'client-frontend-v2', branch: 'develop', stack: 'stack-vue', role: 'frontend' },
    },
  })

  it('читает проектный плагин, области и flow.design', () => {
    const root = makeProject({ [PROFILE_PATH]: PROJECT })
    const read = readProfile(root)
    expect(read).toMatchObject({ project: 'cryptoexch', plansLocation: 'code', jiraProjects: ['SE'] })
    expect(Object.keys(areasOf(read))).toEqual(['exchange', 'client-fe'])
  })

  it('flow.design: spec — план в спеке; без профиля null', () => {
    const root = makeProject({ [PROFILE_PATH]: JSON.stringify({ flow: { design: 'spec' } }) })
    expect(readProfile(root)?.plansLocation).toBe('spec')
    expect(readProfile(makeProject({}))).toBeNull()
  })

  it('свои области проекта: репозиторий из профиля находит свою область', () => {
    const root = makeProject({
      [PROFILE_PATH]: JSON.stringify({ areas: { web: { repo: 'cryptoexch-web', branch: 'main' } } }),
    })
    const areas = areasOf(readProfile(root))
    expect(detectArea(areas, ['git@github.com:CryptoExch/cryptoexch-web.git'])).toBe('web')
    expect(Object.keys(areas)).toEqual(['web'])
  })

  it('битый профиль не ломает расширение: старый набор областей', () => {
    const read = readProfile(makeProject({ [PROFILE_PATH]: '{ не json' }))
    expect(read).toBeNull()
    expect(Object.keys(areasOf(read))).toEqual(['exchange', 'client-fe', 'admin-fe', 'qa-tests'])
  })
})

describe('сведения о репозитории', () => {
  it('путь сабмодуля из .gitmodules: фронт и exchange', () => {
    const front = makeProject({ '.gitmodules': '[submodule "vendor/openspec"]\n\tpath = vendor/openspec\n\turl = x\n' })
    const back = makeProject({ '.gitmodules': '[submodule "third_party/openspec"]\n\tpath = third_party/openspec\n' })
    expect(specSubmodulePath(front)).toBe('vendor/openspec')
    expect(specSubmodulePath(back)).toBe('third_party/openspec')
    expect(specSubmodulePath(makeProject({}))).toBe('vendor/openspec')
  })

  it('команды проверки и подключения спек по package.json', () => {
    const root = makeProject({
      'pnpm-lock.yaml': '',
      'package.json': JSON.stringify({ scripts: { verify: 'x', 'verify:fast': 'y', specs: 'z' } }),
    })
    expect(verifyCommand(root, false)).toBe('pnpm verify')
    expect(verifyCommand(root, true)).toBe('pnpm verify:fast')
    expect(initSpecsCommand(root)).toBe('pnpm specs')
    expect(bumpSpecsCommand(root)).toBe('git submodule update --init --remote vendor/openspec')
  })

  it('exchange без package.json: make verify и голый git', () => {
    const root = makeProject({
      Makefile: 'verify:\n',
      '.gitmodules': '[submodule "x"]\n\tpath = third_party/openspec\n',
    })
    expect(verifyCommand(root, false)).toBe('make verify')
    expect(verifyCommand(root, true)).toBeNull()
    expect(initSpecsCommand(root)).toBe('git submodule update --init third_party/openspec')
  })
})
