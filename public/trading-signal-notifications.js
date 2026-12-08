const API_BASE = "/api/trading-signals";
const POLL_INTERVAL_MS = 15000;
const RECENT_EVENT_LIMIT = 10;

const enableButton = document.getElementById("signal-alert-enable");
const statusElement = document.getElementById("signal-alert-status");
const messageElement = document.getElementById("signal-alert-message");
const eventsElement = document.getElementById("signal-alert-events");

if (enableButton && statusElement && messageElement && eventsElement) {
    let cursor = 0;
    let alertsEnabled = false;
    let pollingStopped = false;
    let audioContext = null;
    let polling = false;

    function setStatus(status, message) {
        statusElement.textContent = status;
        messageElement.textContent = message;
    }

    async function fetchJson(path) {
        const response = await fetch(`${API_BASE}${path}`, {
            method: "GET",
            credentials: "same-origin",
            headers: {
                Accept: "application/json"
            }
        });

        if (response.status === 401) {
            const error = new Error("Please log in to receive trading signals.");
            error.authenticationRequired = true;
            throw error;
        }

        if (!response.ok) {
            throw new Error(`Signal API returned HTTP ${response.status}.`);
        }

        return response.json();
    }

    function formatPrice(price) {
        const value = Number(price);

        if (!Number.isFinite(value)) {
            return "Price unavailable";
        }

        return new Intl.NumberFormat(undefined, {
            maximumFractionDigits: 4
        }).format(value);
    }

    function formatDate(value) {
        const date = new Date(value);

        if (Number.isNaN(date.getTime())) {
            return "Date unavailable";
        }

        return date.toLocaleString();
    }

    function renderRecentEvents(events) {
        eventsElement.replaceChildren();

        if (!Array.isArray(events) || events.length === 0) {
            const item = document.createElement("li");
            item.textContent = "No recent signal events.";
            eventsElement.appendChild(item);
            return;
        }

        for (const event of events) {
            const item = document.createElement("li");
            item.className = "signal-alert-event";

            const heading = document.createElement("strong");
            heading.textContent = `${event.signal} · ${event.symbol}`;

            const details = document.createElement("span");
            details.textContent =
                `Price: ${formatPrice(event.price)} · Score: ${event.score}`;

            const date = document.createElement("time");
            date.textContent = formatDate(event.createdAt);
            date.dateTime = event.createdAt || "";

            item.append(heading, details, date);
            eventsElement.appendChild(item);
        }
    }

    async function loadRecentEvents() {
        const data = await fetchJson(
            `/events/recent?limit=${RECENT_EVENT_LIMIT}`
        );

        renderRecentEvents(data.events);
    }

    function playSignalSound() {
        if (!audioContext || audioContext.state !== "running") {
            return;
        }

        const now = audioContext.currentTime;

        const tones = [
            { frequency: 660, start: 0, duration: 0.12 },
            { frequency: 880, start: 0.16, duration: 0.16 }
        ];

        for (const tone of tones) {
            const oscillator = audioContext.createOscillator();
            const gain = audioContext.createGain();

            oscillator.type = "sine";
            oscillator.frequency.value = tone.frequency;

            gain.gain.setValueAtTime(0.0001, now + tone.start);
            gain.gain.exponentialRampToValueAtTime(
                0.12,
                now + tone.start + 0.015
            );
            gain.gain.exponentialRampToValueAtTime(
                0.0001,
                now + tone.start + tone.duration
            );

            oscillator.connect(gain);
            gain.connect(audioContext.destination);

            oscillator.start(now + tone.start);
            oscillator.stop(now + tone.start + tone.duration + 0.02);
        }
    }

    function showBrowserNotification(event) {
        if (
            !("Notification" in window) ||
            Notification.permission !== "granted"
        ) {
            return;
        }

        try {
            const notification = new Notification(
                `${event.signal} · ${event.symbol}`,
                {
                    body:
                        `Price: ${formatPrice(event.price)} · ` +
                        `Score: ${event.score}`,
                    tag: `trading-signal-${event.id}`,
                    silent: true
                }
            );

            notification.onclick = () => {
                window.focus();
                notification.close();
            };
        } catch (error) {
            console.warn("Unable to display browser notification:", error);
        }
    }

    async function enableAlerts() {
        enableButton.disabled = true;

        try {
            const AudioContextClass =
                window.AudioContext || window.webkitAudioContext;

            if (AudioContextClass && !audioContext) {
                audioContext = new AudioContextClass();
            }

            if (audioContext && audioContext.state === "suspended") {
                await audioContext.resume();
            }

            let permission = "unsupported";

            if ("Notification" in window) {
                permission = Notification.permission;

                if (permission === "default") {
                    permission = await Notification.requestPermission();
                }
            }

            alertsEnabled = true;

            if (permission === "granted") {
                setStatus(
                    "Alerts enabled",
                    "Browser notifications and sound are enabled for new BUY and SELL signals."
                );
            } else if (permission === "denied") {
                setStatus(
                    "Sound enabled · Notifications blocked",
                    "Sound alerts are enabled, but browser notification permission is blocked."
                );
            } else {
                setStatus(
                    "Sound enabled",
                    "Sound alerts are enabled. Browser notifications are not supported or permitted."
                );
            }

            enableButton.textContent = "Disable signal alerts";

            if (audioContext) {
                playSignalSound();
            }
        } catch (error) {
            console.error("Unable to enable signal alerts:", error);

            setStatus(
                "Could not enable alerts",
                "Check browser permissions and try enabling alerts again."
            );
        } finally {
            enableButton.disabled = false;
        }
    }

    function disableAlerts() {
        alertsEnabled = false;
        enableButton.textContent = "Enable signal alerts";

        setStatus(
            "Alerts are off",
            "Recent events will still be collected, but no sound or browser notifications will be sent."
        );
    }

    async function pollForNewEvents() {
        if (polling || pollingStopped) {
            return;
        }

        polling = true;

        try {
            const data = await fetchJson(
                `/events?after_id=${cursor}&limit=100`
            );

            if (!Array.isArray(data.events)) {
                throw new Error("The signal event response is invalid.");
            }

            for (const event of data.events) {
                const eventId = Number(event.id);

                if (!Number.isSafeInteger(eventId) || eventId <= cursor) {
                    continue;
                }

                cursor = eventId;

                if (
                    alertsEnabled &&
                    ["BUY BIAS", "SELL BIAS"].includes(event.signal)
                ) {
                    playSignalSound();
                    showBrowserNotification(event);
                }
            }

            if (data.events.length > 0) {
                await loadRecentEvents();
            }
        } catch (error) {
            if (error.authenticationRequired) {
                pollingStopped = true;
                setStatus(
                    "Login required",
                    "Please log in again to receive your personal trading signals."
                );
            } else {
                console.error("Trading signal polling failed:", error);
                setStatus(
                    alertsEnabled ? "Alerts enabled · Connection issue" : "Waiting for connection",
                    "Could not retrieve new signals. The service will retry automatically."
                );
            }
        } finally {
            polling = false;
        }
    }

    async function initialize() {
        enableButton.addEventListener("click", () => {
            if (alertsEnabled) {
                disableAlerts();
            } else {
                enableAlerts();
            }
        });

        try {
            const latest = await fetchJson("/events/latest-id");
            cursor = Number(latest.latestId);

            if (!Number.isSafeInteger(cursor) || cursor < 0) {
                throw new Error("Invalid latest event cursor.");
            }

            await loadRecentEvents();

            setStatus(
                "Ready · Alerts are off",
                "Recent signals are shown below. Enable alerts to hear and receive notifications for new signals."
            );

            async function scheduleNextPoll() {
                if (pollingStopped) {
                    return;
                }

                await pollForNewEvents();

                if (!pollingStopped) {
                    window.setTimeout(scheduleNextPoll, POLL_INTERVAL_MS);
                }
            }

            window.setTimeout(scheduleNextPoll, POLL_INTERVAL_MS);
        } catch (error) {
            if (error.authenticationRequired) {
                pollingStopped = true;
                setStatus(
                    "Login required",
                    "Please log in to view your personal trading signal events."
                );
            } else {
                console.error("Trading signal initialization failed:", error);
                setStatus(
                    "Unable to load signals",
                    "Check your connection and reload the page. You may need to log in."
                );
            }
        }
    }

    initialize();
}
