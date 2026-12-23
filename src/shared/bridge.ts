// SPDX-License-Identifier: GPL-3.0-only
import type {Services} from './types'

export const procedures={
  app:['settings','preferences','updateAccount','saveModel','testModel','listModels','addRoot','removeRoot',
    'openLink','openDataFolder','backup','exportData','restore','toggleMCP','copyMCP','showLicense','refresh'],
  data:['snapshot','summary','status','sync','syncCatalog','search','tags','getProblem','getStatement','savePractice',
    'deletePractice','scanCode','files','linkCode','readCode','snapshotCode','deleteCodeSnapshot'],
  vp:['getVPHistory','recommendVP','syncVP','saveVP','setVPIntegrity','removeVP'],
  coach:['profile','recommend','sessions','updateSession','reviewQueue','schedule','chat','threads','messages','deleteThread','cancel','revise','historyAccess','setHistoryAccess','setMessageAccess','confirmTraining','memories','saveMemory','deleteMemory']
} satisfies {[K in keyof Services]:(keyof Services[K])[]}

export function permitted(group:string,method:string):group is keyof Services {
  return typeof method==='string' && typeof group==='string' && Object.hasOwn(procedures,group) &&
    (procedures[group as keyof Services] as string[]).includes(method)
}
