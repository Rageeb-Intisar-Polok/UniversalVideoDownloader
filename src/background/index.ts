interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

// Store the latest video snapshot separately for each frame.
const tabVideos = new Map<number, Map<number, DetectedVideo[]>>();

function getTabVideos(tabId: number): DetectedVideo[] {
    const frames = tabVideos.get(tabId);

    if (!frames) {
        return [];
    }

    // Combine all frame snapshots and deduplicate by URL.
    const merged = new Map<string, DetectedVideo>();

    for (const videos of frames.values()) {
        for (const video of videos) {
            merged.set(video.url, video);
        }
    }

    return Array.from(merged.values());
}

// Receive complete detection snapshots from content scripts.
chrome.runtime.onMessage.addListener((message, sender) => {
    if (
        message.type !== "VIDEOS_DETECTED" ||
        sender.tab?.id === undefined
    ) {
        return;
    }

    const tabId = sender.tab.id;
    const frameId = sender.frameId ?? 0;

    const incoming = Array.isArray(message.videos)
        ? message.videos as DetectedVideo[]
        : [];

    const validVideos = incoming.filter(video =>
        video &&
        typeof video.url === "string" &&
        /^https?:\/\//i.test(video.url)
    );

    let frames = tabVideos.get(tabId);

    if (!frames) {
        frames = new Map<number, DetectedVideo[]>();
        tabVideos.set(tabId, frames);
    }

    // Replace this frame's previous snapshot.
    // An empty array therefore removes its previous detections.
    frames.set(frameId, validVideos);

    const combinedVideos = getTabVideos(tabId);

    chrome.runtime.sendMessage({
        type: "VIDEO_LIST_UPDATED",
        tabId,
        videos: combinedVideos
    }).catch(() => {
        // Popup may not be open.
    });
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