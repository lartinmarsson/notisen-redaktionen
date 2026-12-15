import { browserTools } from "./browser.js";
import type { RegisteredTool } from "../types.js";
import { askBotTool } from "./ask-bot.js";
import { askOwnerTool } from "./ask-owner.js";
import { boardCommentTool, boardDoneTool, boardPostTool, boardReadTool, boardTakeTool } from "./board.js";
import { taskCreateTool, taskSubmitTool, taskVerifyTool } from "./tasks.js";
import { handoffAcceptTool, handoffDeclineTool, handOffTool } from "./handoff.js";
import { sendEmailTool } from "./email.js";
import { slackPostTool, slackReadTool } from "./slack.js";
import { forgetTool, rememberTool } from "./memory.js";
import { configureModelsTool, listModelsTool } from "./model-settings.js";
import { searchConversationsTool } from "./conversations.js";
import { getCurrentTimeTool } from "./time.js";
import { proposeRoutineTool } from "./routine.js";
import { cancelFollowupTool, scheduleFollowupTool } from "./followup.js";
import { createSuggestionTool, teamOverviewTool } from "./proactive.js";
import { proposeImprovementTool } from "./improvement.js";
import { webFetchTool } from "./web-fetch.js";
import { webSearchTool } from "./web-search.js";
import { delegateResearchTool } from "./research.js";
import { proposeSkillTool, useSkillTool } from "./skills.js";
import { searchToolsTool } from "./tool-search.js";
import { runCodeTool } from "./code.js";
import { createImageTool } from "./create-image.js";
import { createMapTool } from "./create-map.js";
import { editImageTool, fetchImageTool } from "./image-files.js";
import { addAppTool } from "./manage-apps.js";
import { createBotTool, updateBotTool } from "./manage-bots.js";
import { shareFileTool } from "./share-file.js";
import { tableAppendTool, tableReadTool } from "./table.js";
import { deleteFileTool, listFilesTool, readFileTool, writeFileTool } from "./workspace.js";

export function builtinTools(): RegisteredTool[] {
  return [
    rememberTool,
    forgetTool,
    listModelsTool,
    configureModelsTool,
    searchConversationsTool,
    getCurrentTimeTool,
    webFetchTool,
    webSearchTool,
    delegateResearchTool,
    listFilesTool,
    readFileTool,
    writeFileTool,
    deleteFileTool,
    tableAppendTool,
    tableReadTool,
    shareFileTool,
    createImageTool,
    fetchImageTool,
    editImageTool,
    createMapTool,
    runCodeTool,
    sendEmailTool,
    slackReadTool,
    slackPostTool,
    askBotTool,
    askOwnerTool,
    handOffTool,
    handoffAcceptTool,
    handoffDeclineTool,
    boardPostTool,
    boardReadTool,
    boardTakeTool,
    boardCommentTool,
    boardDoneTool,
    taskCreateTool,
    taskSubmitTool,
    taskVerifyTool,
    proposeRoutineTool,
    scheduleFollowupTool,
    cancelFollowupTool,
    createSuggestionTool,
    proposeImprovementTool,
    teamOverviewTool,
    createBotTool,
    updateBotTool,
    addAppTool,
    useSkillTool,
    proposeSkillTool,
    searchToolsTool,
    ...browserTools(),
  ];
}
