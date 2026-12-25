import { ChatUpkeep } from './chat-upkeep';
import { SalonLlmLogs } from './llm-logs';
import { SceneCloses } from './scene-closes';

/** What this lane's pieces of one Salon share. The Salon's view provides them; any piece in it may inject them. */
export const SALON_KEEPING = [ChatUpkeep, SalonLlmLogs, SceneCloses];
