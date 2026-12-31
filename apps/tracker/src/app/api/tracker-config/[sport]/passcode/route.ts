import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Sport-template passcodes were removed. Each tournament has its own passcode. */
export async function POST() {
  return NextResponse.json(
    { error: "Set the unlock passcode on the tournament, not the sport template." },
    { status: 410 }
  );
}
