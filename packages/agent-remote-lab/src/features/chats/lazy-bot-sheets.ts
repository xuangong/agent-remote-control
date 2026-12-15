// The new bot's, the bot removal's and the groups' sheets open on the person's request, so their code is a chunk of its own that the first paint does
// not parse; the Workbench's idle preload loads it after the first rows.
import { lazySurface } from '@orchardworks/agent-client-web/react';

const newBotSheet = lazySurface(() => import('./NewBotSheet.js'), module => module.NewBotSheet, { frame: 'overlay' });
const removeBotSheet = lazySurface(() => import('./RemoveBotSheet.js'), module => module.RemoveBotSheet, { frame: 'overlay' });

const loadGroupSheets = () => import('./GroupSheets.js');
const groupNameSheet = lazySurface(() => loadGroupSheets(), module => module.GroupNameSheet, { frame: 'overlay' });
const groupNotificationsSheet = lazySurface(() => loadGroupSheets(), module => module.GroupNotificationsSheet, { frame: 'overlay' });
const addAssistantsSheet = lazySurface(() => loadGroupSheets(), module => module.AddAssistantsSheet, { frame: 'overlay' });
const deleteGroupSheet = lazySurface(() => loadGroupSheets(), module => module.DeleteGroupSheet, { frame: 'overlay' });
const moveToGroupSheet = lazySurface(() => loadGroupSheets(), module => module.MoveToGroupSheet, { frame: 'overlay' });

export const LazyNewBotSheet = newBotSheet.Later;
export const LazyRemoveBotSheet = removeBotSheet.Later;
export const LazyGroupNameSheet = groupNameSheet.Later;
export const LazyGroupNotificationsSheet = groupNotificationsSheet.Later;
export const LazyAddAssistantsSheet = addAssistantsSheet.Later;
export const LazyDeleteGroupSheet = deleteGroupSheet.Later;
export const LazyMoveToGroupSheet = moveToGroupSheet.Later;

export const preloadBotSheets = () => Promise.all([newBotSheet, removeBotSheet, groupNameSheet, groupNotificationsSheet, addAssistantsSheet, deleteGroupSheet, moveToGroupSheet]
  .map(sheet => sheet.preload()));
