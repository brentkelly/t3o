/**
 * T3O-156: a parent's plan edit forwarded onto a split child steers the child's running agent,
 * once, and leaves a parked one alone.
 */
import {
  BoardCardId,
  boardCardStepState,
  boardForwardedPlanInstruction,
  boardPlanId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  buildingCard,
  codexStep,
  movedToBuilding,
  settingsWith,
  turnInterruptRequested,
  withGovernor,
  type HarnessCommand,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";

const parent = BoardCardId.make("card-parent");

const oneCard = (id: string) => ({
  board: { cards: [buildingCard(id, "m")], nextCardNumberByProject: {} },
  settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
});

const planWritten = (cardId: string, sequence: number, forwarded: boolean): HarnessEvent =>
  ({
    type: "board.plan-written",
    sequence,
    payload: {
      cardId,
      planId: boardPlanId(BoardCardId.make(cardId), "p1"),
      body: "new body",
      plan: {},
      ...(forwarded ? { forwardedFromCardId: parent } : {}),
    },
  }) as unknown as HarnessEvent;

const sends = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter(
    (command): command is Extract<HarnessCommand, { type: "thread.send" }> =>
      command.type === "thread.send",
  );

it.effect("a forwarded plan edit steers the child's running build once", () =>
  withGovernor(oneCard("fwd-live"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      yield* pumpDomain(movedToBuilding(buildingCard("fwd-live", "m"), 1));
      const state = boardCardStepState(yield* board, BoardCardId.make("fwd-live"));
      assert.strictEqual(state?.status, "running");
      const before = sends(yield* commands).length;

      yield* pumpDomain(planWritten("fwd-live", 2, true));
      // The child's own edits carry no forwarding mark, so they never message it.
      yield* pumpDomain(planWritten("fwd-live", 3, false));

      const after = sends(yield* commands);
      assert.strictEqual(after.length, before + 1);
      assert.strictEqual(after.at(-1)?.threadId, state!.threadId);
      assert.strictEqual(after.at(-1)?.delivery, "steer");
      assert.strictEqual(
        after.at(-1)?.text,
        boardForwardedPlanInstruction(parent, boardPlanId(BoardCardId.make("fwd-live"), "p1")),
      );
    }),
  ),
);

it.effect("a parked child is not messaged", () =>
  withGovernor(oneCard("fwd-paused"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      yield* pumpDomain(movedToBuilding(buildingCard("fwd-paused", "m"), 1));
      const state = boardCardStepState(yield* board, BoardCardId.make("fwd-paused"));
      yield* pumpDomain(turnInterruptRequested(state!.threadId!, 2));
      assert.strictEqual(
        boardCardStepState(yield* board, BoardCardId.make("fwd-paused"))?.status,
        "paused",
      );
      const before = sends(yield* commands).length;

      yield* pumpDomain(planWritten("fwd-paused", 3, true));

      assert.strictEqual(sends(yield* commands).length, before);
    }),
  ),
);
