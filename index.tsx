import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { ChannelStore, FluxDispatcher, RestAPI, showToast, Toasts, UserStore, VoiceStateStore } from "@webpack/common";

const { selectVoiceChannel } = findByPropsLazy("selectVoiceChannel", "selectChannel");
const logger = new Logger("IDidntFinish");

const settings = definePluginSettings({
    autoReconnect: {
        type: OptionType.BOOLEAN,
        description: "Automatically reconnect when disconnected (kicked) from a voice channel",
        default: true,
    },
    autoUnmute: {
        type: OptionType.BOOLEAN,
        description: "Automatically remove server mute/deafen if you have permissions",
        default: true,
    },
    actionDelay: {
        type: OptionType.NUMBER,
        description: "Delay (in seconds) before reverting the administrator's actions",
        default: 0,
    },
});

interface VoiceStateUpdate {
    userId: string;
    channelId?: string | null;
    oldChannelId?: string | null;
    sessionId?: string | null;
    mute?: boolean;
    deaf?: boolean;
    suppress?: boolean;
}

let lastChannelId: string | null = null;
let intentionalDisconnect = false;
let intentionalDisconnectTimer: ReturnType<typeof setTimeout> | null = null;

function getGuildIdForChannel(channelId: string): string | null {
    const channel = ChannelStore.getChannel(channelId) as any;
    return channel?.guild_id ?? channel?.guildId ?? channel?.getGuildId?.() ?? null;
}

async function removeServerMute(guildId: string, myId: string) {
    const delayMs = (settings.store.actionDelay || 0) * 1000;
    if (delayMs > 0) {
        logger.info(`Waiting ${delayMs}ms before unmuting...`);
        await new Promise(resolve => setTimeout(resolve, delayMs));
    }
    
    try {
        await RestAPI.patch({
            url: `/guilds/${guildId}/members/${myId}`,
            body: { mute: false, deaf: false },
        });
        logger.info(`Successfully unmuted/undeafened in guild ${guildId}`);
        showToast("Auto-removed server mute/deafen", Toasts.Type.SUCCESS);
    } catch (e: any) {
        logger.warn("Failed to unmute/undeafen (likely missing permissions)", e);
    }
}

function onVoiceChannelSelect(e: any) {
    if (e.channelId === null) {
        intentionalDisconnect = true;
        if (intentionalDisconnectTimer) clearTimeout(intentionalDisconnectTimer);
        intentionalDisconnectTimer = setTimeout(() => {
            intentionalDisconnect = false;
        }, 3000); // 3 seconds grace period
    }
}

function onVoiceStateUpdates(e: { voiceStates?: VoiceStateUpdate[]; }) {
    const myId = UserStore.getCurrentUser()?.id;
    if (!myId) return;

    for (const state of e.voiceStates ?? []) {
        if (state.userId !== myId) continue;

        if (!state.channelId) {
            // We got disconnected
            if (intentionalDisconnect) {
                // We left manually, so just update lastChannelId and reset flag
                lastChannelId = null;
            } else if (settings.store.autoReconnect && lastChannelId) {
                // We were kicked, reconnect
                const targetChannelId = lastChannelId;
                const delayMs = (settings.store.actionDelay || 0) * 1000;
                
                logger.info(`Kicked from voice channel, auto-reconnecting to ${targetChannelId} in ${delayMs}ms`);
                setTimeout(() => {
                    selectVoiceChannel(targetChannelId);
                    showToast("Auto-reconnected after being disconnected", Toasts.Type.MESSAGE);
                }, delayMs);
            }
        } else {
            // We are in a voice channel
            lastChannelId = state.channelId;

            // Check if we are server muted/deafened
            if (settings.store.autoUnmute && (state.mute || state.deaf)) {
                const guildId = getGuildIdForChannel(state.channelId);
                if (guildId) {
                    void removeServerMute(guildId, myId);
                }
            }
        }
    }
}

export default definePlugin({
    name: "I Didn't Finish",
    description: "Automatically reconnects you when disconnected from a voice channel, and auto-removes server mute/deafens if you have permissions.",
    authors: [{ name: "zeynor", id: 331372997065834497n }],
    tags: ["Voice", "Moderation"],
    settings,

    start() {
        const myId = UserStore.getCurrentUser()?.id;
        if (myId) {
            const myState = (VoiceStateStore as any).getVoiceStateForUser?.(myId);
            if (myState && myState.channelId) {
                lastChannelId = myState.channelId;
            }
        }
        
        FluxDispatcher.subscribe("VOICE_CHANNEL_SELECT", onVoiceChannelSelect);
        FluxDispatcher.subscribe("VOICE_STATE_UPDATES", onVoiceStateUpdates);
        logger.info("Started");
    },

    stop() {
        if (intentionalDisconnectTimer) clearTimeout(intentionalDisconnectTimer);
        FluxDispatcher.unsubscribe("VOICE_CHANNEL_SELECT", onVoiceChannelSelect);
        FluxDispatcher.unsubscribe("VOICE_STATE_UPDATES", onVoiceStateUpdates);
        logger.info("Stopped");
    },
});
