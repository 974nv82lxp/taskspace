const originalFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
    const requestUrl = input instanceof Request
        ? input.url
        : input instanceof URL
            ? input.href
            : String(input);

    const url = new URL(requestUrl);

    if (
        url.origin === "https://finnhub.io" &&
        url.pathname === "/api/v1/quote"
    ) {
        return new Response(
            JSON.stringify({
                c: 150,
                d: 0,
                dp: 0,
                o: 150,
                pc: 150,
                h: 150,
                l: 150,
                t: Math.floor(Date.now() / 1000)
            }),
            {
                status: 200,
                headers: {
                    "Content-Type": "application/json"
                }
            }
        );
    }

    if (url.hostname === "finnhub.io") {
        return new Response(
            JSON.stringify({ error: "Unmocked Finnhub request blocked in tests." }),
            {
                status: 501,
                headers: { "Content-Type": "application/json" }
            }
        );
    }

    return originalFetch(input, init);
};
