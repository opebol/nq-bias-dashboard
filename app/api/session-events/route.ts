import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

type EventTag = {
  type: "FOMC" | "CPI" | "PPI" | "NFP" | "BANK_HOLIDAY" | "EARLY_CLOSE" | "OTHER";
  label: string;
  timeNy?: string;
  severity: "BLOCK" | "HIGH" | "MEDIUM";
  confirmed: boolean;
  details: string;
};

type SessionEventsResponse = {
  date: string;
  marketStatus: "OPEN" | "EARLY_CLOSE" | "CLOSED";
  events: EventTag[];
  summary: string;
  sources: string[];
};

const GEMINI_MODEL = "gemini-2.5-flash";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const date = String(body?.date || "").trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json(
        { error: "Podaj poprawną datę w formacie YYYY-MM-DD." },
        { status: 400 }
      );
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: "Brak GEMINI_API_KEY w zmiennych środowiskowych." },
        { status: 500 }
      );
    }

    const prompt = `
Sprawdź w Google Search FAKTYCZNY harmonogram rynków USA (CME Nasdaq-100 futures / MNQ oraz NYSE/US macro) dla dokładnej daty: ${date}.

Musisz zweryfikować:
1. Czy tego dnia jest US Bank Holiday / święto giełdowe (rynek zamknięty lub skrócona sesja CME equity index futures)?
2. Czy jest EARLY CLOSE (wcześniejsze zamknięcie, np. 13:00/13:15 ET przed świętem)?
3. Czy tego dnia jest FOMC Rate Decision / FOMC Minutes, CPI, PPI, NFP lub inny kluczowy release makro USA o 08:30 ET / 10:00 ET / 14:00 ET?

ZASADY:
- Podaj WYŁĄCZNIE fakty potwierdzone w wynikach wyszukiwania dla daty ${date}. Nie zgaduj.
- Jeśli dla danej kategorii nic nie ma w oficjalnym kalendarzu na ${date}, nie wymyślaj.
- Zwróć WYŁĄCZNIE poprawny JSON w tym formacie:
{
  "date": "${date}",
  "marketStatus": "OPEN" | "EARLY_CLOSE" | "CLOSED",
  "summary": "Krótkie 1-2 zdania po polsku: czy sesja MNQ jest normalna, skrócona, czy zamknięta i co najważniejszego jest tego dnia.",
  "events": [
    {
      "type": "FOMC" | "CPI" | "PPI" | "NFP" | "BANK_HOLIDAY" | "EARLY_CLOSE" | "OTHER",
      "label": "np. FOMC Rate Decision / Early Close (13:00 ET)",
      "timeNy": "np. 14:00 NY (opcjonalnie)",
      "severity": "BLOCK" | "HIGH" | "MEDIUM",
      "confirmed": true,
      "details": "Krótki potwierdzony konkret po polsku."
    }
  ]
}
`.trim();

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          tools: [{ googleSearch: {} }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
          },
        }),
      }
    );

    const data = await geminiRes.json();
    if (!geminiRes.ok) {
      return NextResponse.json(
        { error: data?.error?.message || "Błąd Gemini API (Search)." },
        { status: 500 }
      );
    }

    const rawText =
      data?.candidates?.[0]?.content?.parts
        ?.map((p: { text?: string }) => p.text || "")
        .join("") || "{}";

    let parsed: Omit<SessionEventsResponse, "sources">;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const match = rawText.match(/\{[\s\S]*\}/);
      parsed = match
        ? JSON.parse(match[0])
        : {
            date,
            marketStatus: "OPEN",
            summary: "Nie udało się sparsować odpowiedzi wyszukiwarki.",
            events: [],
          };
    }

    const groundingChunks =
      data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources: string[] = Array.from(
      new Set(
        groundingChunks
          .map((c: { web?: { uri?: string } }) => c?.web?.uri)
          .filter((u: unknown): u is string => typeof u === "string" && u.length > 0)
      )
    );

    const result: SessionEventsResponse = {
      date: parsed.date || date,
      marketStatus: parsed.marketStatus || "OPEN",
      summary: parsed.summary || "",
      events: Array.isArray(parsed.events) ? parsed.events : [],
      sources,
    };

    return NextResponse.json(result);
  } catch (e: unknown) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Błąd sprawdzania daty." },
      { status: 500 }
    );
  }
}
