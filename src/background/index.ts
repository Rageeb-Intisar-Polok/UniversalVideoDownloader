interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

interface FrameSnapshot {
    videos: DetectedVideo[];
    lastSeen: number;
}

const FRAME_TIMEOUT_MS = 30_000;

const tabVideos = new Map<number, Map<number, FrameSnapshot>>();

function pruneStaleFrames(tabId: number): void {
    const frames = tabVideos.get(tabId);

    if (!frames) return;

    const now = Date.now();

    for (const [frameId, snapshot] of frames.entries()) {
        if (now - snapshot.lastSeen > FRAME_TIMEOUT_MS) {
            frames.delete(frameId);
        }
    }

    if (frames.size === 0) {
        tabVideos.delete(tabId);
    }
}

function getTabVideos(tabId: number): DetectedVideo[] {
    pruneStaleFrames(tabId);

    const frames = tabVideos.get(tabId);

    if (!frames) return [];

    const merged = new Map<string, DetectedVideo>();

    for (const snapshot of frames.values()) {
        for (const video of snapshot.videos) {
            merged.set(video.url, video);
        }
    }

    return Array.from(merged.values());
}

function updateFrame(
    tabId: number,
    frameId: number,
    videos: DetectedVideo[]
): void {
    let frames = tabVideos.get(tabId);

    if (!frames) {
        frames = new Map<number, FrameSnapshot>();
        tabVideos.set(tabId, frames);
    }

    frames.set(frameId, {
        videos,
        lastSeen: Date.now()
    });
}

function notifyPopup(tabId: number): void {
    chrome.runtime.sendMessage({
        type: "VIDEO_LIST_UPDATED",
        tabId,
        videos: getTabVideos(tabId)
    }).catch(() => {
        // Popup may not be open.
    });
}

// Receive detection snapshots and frame heartbeats.
chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.tab?.id === undefined) return;

    const tabId = sender.tab.id;
    const frameId = sender.frameId ?? 0;

    if (message.type === "FRAME_HEARTBEAT") {
        const frames = tabVideos.get(tabId);
        const existing = frames?.get(frameId);

        updateFrame(
            tabId,
            frameId,
            existing?.videos ?? []
        );

        // Heartbeats also trigger stale-frame cleanup.
        pruneStaleFrames(tabId);
        return;
    }

    if (message.type === "VIDEOS_DETECTED") {
        const incoming = Array.isArray(message.videos)
            ? message.videos as DetectedVideo[]
            : [];

        const validVideos = incoming.filter(video =>
            video &&
            typeof video.url === "string" &&
            /^https?:\/\//i.test(video.url)
        );

        updateFrame(tabId, frameId, validVideos);

        pruneStaleFrames(tabId);
        notifyPopup(tabId);
    }
});

// Clear detections when a tab starts loading a new page.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "loading") {
        tabVideos.delete(tabId);
    }
});

// Remove data when a tab closes.
chrome.tabs.onRemoved.addListener(tabId => {
    tabVideos.delete(tabId);
});

// Handle popup requests.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {

    if (message.type === "GET_VIDEOS") {
        chrome.tabs.query({
            active: true,
            currentWindow: true
        }).then(tabs => {
            const tabId = tabs[0]?.id;

            sendResponse({
                videos: tabId !== undefined
                    ? getTabVideos(tabId)
                    : []
            });
        }).catch(error => {
            sendResponse({
                videos: [],
                error: String(error)
            });
        });

        return true;
    }

    if (message.type === "DOWNLOAD_VIDEO") {
        const video = message.video as DetectedVideo;

        if (!video?.url || !/^https?:/i.test(video.url)) {
            sendResponse({
                success: false,
                error: "Invalid video URL."
            });
            return;
        }

        let filename: string;

        try {
            const url = new URL(video.url);

            const extension = url.pathname.match(
                /\.(mp4|webm|ogg)$/i
            )?.[1]?.toLowerCase() ?? "mp4";

            const safeTitle = (video.title || "video")
                .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
                .slice(0, 120);

            filename =
                `UniversalVideoDownloader/${safeTitle}.${extension}`;

        } catch {
            sendResponse({
                success: false,
                error: "Invalid video URL."
            });
            return;
        }

        chrome.downloads.download({
            url: video.url,
            filename,
            saveAs: true
        }).then(downloadId => {
            sendResponse({
                success: true,
                downloadId
            });
        }).catch(error => {
            sendResponse({
                success: false,
                error: String(error)
            });
        });

        return true;
    }
});