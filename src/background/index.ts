interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

const tabVideos = new Map<number, DetectedVideo[]>();

// Receive detection results from content scripts
chrome.runtime.onMessage.addListener((message, sender) => {
    if (
        message.type === "VIDEOS_DETECTED" &&
        sender.tab?.id !== undefined
    ) {
        const tabId = sender.tab.id;
        const incoming = message.videos as DetectedVideo[];
        const existing = tabVideos.get(tabId) ?? [];

        const merged = new Map(
            [...existing, ...incoming].map(video => [video.url, video])
        );

        tabVideos.set(tabId, Array.from(merged.values()));

        chrome.runtime.sendMessage({
            type: "VIDEO_LIST_UPDATED",
            tabId,
            videos: tabVideos.get(tabId)
        }).catch(() => {
            // Popup may not be open.
        });
    }
});

// Remove data when a tab closes
chrome.tabs.onRemoved.addListener(tabId => {
    tabVideos.delete(tabId);
});

// Handle popup requests
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {

    if (message.type === "GET_VIDEOS") {
        chrome.tabs.query({
            active: true,
            currentWindow: true
        }).then(tabs => {
            const tabId = tabs[0]?.id;

            sendResponse({
                videos: tabId !== undefined
                    ? tabVideos.get(tabId) ?? []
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