// Build-time only. A URL, wallet session or preference cannot enable spending.
export const reviewMode = import.meta.env.MODE === "review";
