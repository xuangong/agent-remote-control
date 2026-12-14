// The new bot's, the bot removal's and the groups' sheets open on the person's request, so their code is a chunk of its own that the first paint does
// not parse; the Workbench's idle preload loads it after the first rows.
import { lazySurface } from '@orchardworks/agent-client-web/react';
import type { NewBotSheet } from './NewBotSheet.js';
import type { RemoveBotSheet } from './RemoveBotSheet.js';
import type * as GroupSheets from './GroupSheets.js';

const newBotSheet = lazySurface<typeof NewBotSheet>(() => import('./NewBotSheet.js').then(module => module.NewBotSheet));
const removeBotSheet = lazySurface<typeof RemoveBotSheet>(() => import('./RemoveBotSheet.js').then(module => module.RemoveBotSheet));

const loadGroupSheets = () => import('./GroupSheets.js');
const groupNameSheet = lazySurface<typeof GroupSheets.GroupNameSheet>(() => loadGroupSheets().then(module => module.GroupNameSheet));
const groupNotificationsSheet = lazySurface<typeof GroupSheets.GroupNotificationsSheet>(() => loadGroupSheets().then(module => module.GroupNotificationsSheet));
const addAssistantsSheet = lazySurface<typeof GroupSheets.AddAssistantsSheet>(() => loadGroupSheets().then(module => module.AddAssistantsSheet));
const deleteGroupSheet = lazySurface<typeof GroupSheets.DeleteGroupSheet>(() => loadGroupSheets().then(module => module.DeleteGroupSheet));
const moveToGroupSheet = lazySurface<typeof GroupSheets.MoveToGroupSheet>(() => loadGroupSheets().then(module => module.MoveToGroupSheet));

export const LazyNewBotSheet = newBotSheet.Later;
export const LazyRemoveBotSheet = removeBotSheet.Later;
export const LazyGroupNameSheet = groupNameSheet.Later;
export const LazyGroupNotificationsSheet = groupNotificationsSheet.Later;
export const LazyAddAssistantsSheet = addAssistantsSheet.Later;
export const LazyDeleteGroupSheet = deleteGroupSheet.Later;
export const LazyMoveToGroupSheet = moveToGroupSheet.Later;

export const preloadBotSheets = () => Promise.all([newBotSheet, removeBotSheet, groupNameSheet, groupNotificationsSheet, addAssistantsSheet, deleteGroupSheet, moveToGroupSheet]
  .map(sheet => sheet.preload()));
