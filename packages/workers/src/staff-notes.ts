export type {
  AccidentalCustomerReplyMetadata,
  MentionableStaff,
  MissingCompanyDocPrompt,
  NoteAttachmentPayload,
  PendingAcrioCandidateOption,
  PendingAcrioNoteAction,
  ScheduledTaskNoteMetadata,
  StaffNotification,
} from "./staff-notes/types";

export {
  archiveStaffNotifications,
  createNotification,
  deleteStaffNotifications,
  ensureStaffNotificationsTable,
  listStaffNotifications,
  markStaffNotificationsRead,
  notifyCallbackRequest,
  parseNoteMentions,
} from "./staff-notes/notifications";

export {
  dispatchStaffCustomerReply,
  executeAcrioPendingNoteAction,
  promoteMissingDocNoteToPendingAction,
  settleOpenNoteActionsAfterOutbound,
  syncScheduledTaskNoteState,
} from "./staff-notes/pending-actions";

export {
  claimAndRunStaffNoteJobs,
  requeueStaleStaffNoteJobs,
  runStaffNoteAnswerJob,
} from "./staff-notes/acrio-note-ai";

export {
  buildSmartCorrectedReplyOption,
  convertInternalNoteToCustomerMessage,
  detectAccidentalCustomerReplyInNote,
} from "./staff-notes/accidental-reply";

export { processStaffNote } from "./staff-notes/note-processor";
