interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

interface DownloadResponse {
    success: boolean;
    error?: string;
    downloadId?: string;
    url?: string;
}

interface DownloadStatus {
    active: boolean;
    download: {
        downloadId: string;
        url: string;
        percent: number;
        speed: string;
        eta: string | null;
    } | null;
}

const list = document.getElementById("video-list")!;
const statusElement = document.getElementById("status")!;
const refresh = document.getElementById("refresh")!;
const currentPageDownload =
    document.getElementById("download-current-page") as HTMLButtonElement;

let activeDownloadId: string | null = null;
let activeDownloadUrl: string | null = null;
let activePercent = 0;

function updateDownloadControls(): void {
    const buttons = list.querySelectorAll<HTMLButtonElement>(
        "button.download"
    );

    buttons.forEach(button => {
        const matchesActive =
            activeDownloadId !== null &&
            button.dataset.downloadUrl === activeDownloadUrl;

        button.disabled = activeDownloadId !== null;

        if (matchesActive) {
            button.textContent = `Downloading ${activePercent.toFixed(1)}%`;
        } else if (activeDownloadId !== null) {
            button.textContent = "Another download running";
        } else if (
            button.textContent.startsWith("Downloading") ||
            button.textContent === "Another download running"
        ) {
            button.textContent = "Download";
        }
    });

    currentPageDownload.disabled = activeDownloadId !== null;

    if (activeDownloadId !== null) {
        currentPageDownload.textContent = "Download in progress";
    } else if (
        currentPageDownload.textContent === "Download in progress"
    ) {
        currentPageDownload.textContent = "Download this page";
    }
}

function showProgress(
    downloadId: string,
    percent: number,
    speed: string,
    eta: string | null
): void {
    if (activeDownloadId !== downloadId) return;

    activePercent = percent;

    const details = [
        `${percent.toFixed(1)}%`,
        speed,
        eta ? `ETA ${eta}` : ""
    ].filter(Boolean).join(" · ");

    statusElement.textContent = `Downloading: ${details}`;
    updateDownloadControls();
}

function startDownload(
    url: string,
    button: HTMLButtonElement,
    messageType: string,
    video?: DetectedVideo
): void {
    if (activeDownloadId !== null) {
        statusElement.textContent = "Another download is already running.";
        return;
    }

    button.disabled = true;
    button.textContent = "Connecting to downloader...";
    statusElement.textContent = "Starting download...";

    chrome.runtime.sendMessage({
        type: messageType,
        ...(video ? { video } : {})
    }, (response: DownloadResponse) => {
        const error = chrome.runtime.lastError;

        if (error || !response?.success || !response.downloadId) {
            button.disabled = false;
            button.textContent = "Download";
            statusElement.textContent =
                response?.error || error?.message || "Could not start download.";
            return;
        }

        activeDownloadId = response.downloadId;
        activeDownloadUrl = response.url ?? url;
        activePercent = 0;

        updateDownloadControls();
        statusElement.textContent = "Download started...";
    });
}

function renderVideos(videos: DetectedVideo[]): void {
    list.replaceChildren();
    statusElement.textContent = `${videos.length} video(s) detected`;

    if (videos.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty";
        empty.textContent = "No accessible video sources detected.";
        list.appendChild(empty);
        updateDownloadControls();
        return;
    }

    videos.forEach(video => {
        const item = document.createElement("div");
        item.className = "video-item";

        const title = document.createElement("div");
        title.className = "video-title";
        title.textContent = video.title;

        const type = document.createElement("div");
        type.className = "video-type";
        type.textContent = video.type;

        const url = document.createElement("div");
        url.className = "video-url";
        url.textContent = video.url;
        url.title = video.url;

        const button = document.createElement("button");
        button.className = "download";
        button.textContent = "Download";
        button.dataset.downloadUrl = video.url;

        button.addEventListener("click", () => {
            startDownload(video.url, button, "DOWNLOAD_VIDEO", video);
        });

        item.append(title, type, url, button);
        list.appendChild(item);
    });

    updateDownloadControls();
}

function loadVideos(): void {
    statusElement.textContent = "Scanning current page...";

    chrome.runtime.sendMessage({ type: "GET_VIDEOS" }, response => {
        if (chrome.runtime.lastError) {
            statusElement.textContent = "Unable to retrieve videos.";
            return;
        }

        renderVideos(response?.videos ?? []);
    });
}

function refreshDetection(): void {
    chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
        const tabId = tabs[0]?.id;

        if (tabId === undefined) {
            statusElement.textContent = "No active tab.";
            return;
        }

        chrome.tabs.sendMessage(
            tabId,
            { type: "REFRESH_DETECTION" },
            () => {
                if (chrome.runtime.lastError) {
                    statusElement.textContent = "This page cannot be scanned.";
                    return;
                }

                loadVideos();
            }
        );
    });
}

function loadDownloadStatus(): void {
    chrome.runtime.sendMessage(
        { type: "GET_DOWNLOAD_STATUS" },
        (response: DownloadStatus) => {
            if (chrome.runtime.lastError || !response?.active || !response.download) {
                return;
            }

            activeDownloadId = response.download.downloadId;
            activeDownloadUrl = response.download.url;
            activePercent = response.download.percent;

            showProgress(
                activeDownloadId,
                response.download.percent,
                response.download.speed,
                response.download.eta
            );

            updateDownloadControls();
        }
    );
}

chrome.runtime.onMessage.addListener(message => {
    if (message.type === "DOWNLOAD_PROGRESS") {
        showProgress(
            message.downloadId,
            Number(message.percent) || 0,
            String(message.speed ?? ""),
            message.eta ?? null
        );
    }

    if (message.type === "DOWNLOAD_FINISHED") {
        if (activeDownloadId !== message.downloadId) return;

        activeDownloadId = null;
        activeDownloadUrl = null;
        activePercent = 0;

        updateDownloadControls();

        if (message.success) {
            statusElement.textContent = `Saved: ${message.fileName ?? message.filePath ?? "Download complete"}`;
        } else {
            statusElement.textContent =
                message.error || "Download failed.";
        }
    }
});

currentPageDownload.addEventListener("click", () => {
    startDownload("", currentPageDownload, "DOWNLOAD_CURRENT_PAGE");
});

refresh.addEventListener("click", refreshDetection);

refreshDetection();
loadDownloadStatus();