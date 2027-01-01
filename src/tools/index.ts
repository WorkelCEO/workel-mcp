/**
 * The tool registry: every read tool this server exposes, as an array of
 * `ToolFactory` — ready to hand straight to `buildServer(client, caps,
 * READ_TOOLS)` (server.ts). Nine tools across seven modules (`workel_projects`
 * and `workel_tasks` each export two factories, one per read action their
 * backend controller exposes — `ProjectsController`/`TasksController` bundle
 * index+show the same way).
 *
 * `src/conventions.test.ts` treats this array as the live source of truth —
 * it never hand-copies the tool list, so adding, removing, or renaming a
 * tool here is exactly what that test's assertions react to.
 */

import type { ToolFactory } from './defineTool';
import { workelWhoami } from './workel_whoami';
import { workelListProjects, workelGetProject } from './workel_projects';
import { workelListProjectColumns } from './workel_project_columns';
import { workelListMembers } from './workel_members';
import { workelListTasks, workelGetTask } from './workel_tasks';
import { workelListTaskComments } from './workel_task_comments';
import { workelListTaskActivity } from './workel_task_activity';
import { workelListEvents } from './workel_events';
import { workelListTimeEntries } from './workel_time_entries';
import { workelFindFreeTime } from './workel_free_time';
import { workelGetDoc, workelListDocs } from './workel_docs';
import { workelListChatMessages, workelListChats } from './workel_chat';
import { workelGetFile, workelListFiles } from './workel_files';
import { workelListActivity, workelSearch } from './workel_activity_search';
import { workelGetContact, workelListContacts } from './workel_contacts';
import { workelGetNote, workelListNotes } from './workel_notes';
import { workelGetRunningTimer } from './workel_timer';
import { workelShowBoard, workelShowDay, workelShowTasks } from './show';
import { workelShowFollowUps, workelShowFormResults, workelShowHours } from './showMine';
import { workelShowLateTasks, workelShowProjectStatus, workelShowTeamLoad } from './showWork';
import { workelListBookingTimes } from './answerBookings';
import { workelGetForm, workelListBookings, workelListFormResponses, workelListForms } from './workel_forms_bookings';
import { workelGetCall, workelListCalls } from './workel_calls';
import { workelGetSheet, workelListSheets } from './workel_sheets';
import { workelShowClient } from './showClient';
import { workelGetMail, workelShowMail } from './workel_mail';

export const READ_TOOLS: ToolFactory[] = [
  workelWhoami,
  workelListProjects,
  workelGetProject,
  workelListProjectColumns,
  workelListMembers,
  workelListTasks,
  workelGetTask,
  workelListTaskComments,
  workelListTaskActivity,
  workelListEvents,
  workelFindFreeTime,
  workelListTimeEntries,
  workelGetRunningTimer,
  workelSearch,
  workelListActivity,
  workelListDocs,
  workelGetDoc,
  workelListChats,
  workelListChatMessages,
  workelListFiles,
  workelGetFile,
  workelListContacts,
  workelGetContact,
  workelListNotes,
  workelGetNote,
  workelListForms,
  workelGetForm,
  workelListFormResponses,
  workelListBookings,
  workelListBookingTimes,
  workelShowTasks,
  workelShowBoard,
  workelShowDay,
  workelShowLateTasks,
  workelShowTeamLoad,
  workelShowProjectStatus,
  workelShowFollowUps,
  workelShowHours,
  workelShowFormResults,
  workelShowClient,
  workelListCalls,
  workelGetCall,
  workelListSheets,
  workelGetSheet,
  workelShowMail,
  workelGetMail,
];

export * from './conventions';
