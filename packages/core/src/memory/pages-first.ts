/**
 * When memory runs low, pages are closed before agents (ADR 0066 point 2). A page can be opened again and loses at most
 * what was typed into it; an agent loses its work. Pure.
 *
 * **Sooner by time, not by an agreement.** The window has the pages, and the watchdog that ends agents may run in
 * another process (`lotsman listen`). It acts when memory was very tight for ten seconds, or five in an emergency
 * (`MemoryStages`). This acts on the second look in a row, or at once in an emergency, so the pages are gone by then,
 * and when that was enough no agent is ended at all.
 */

import { STAGE, stageOf, type MemoryMarks, type MemoryReading } from './stages.ts';

/** Two looks and their distance stay well below the watchdog's ten seconds. Only looked at while a page is open. */
export const PAGES_LOOK_MS = 2_000;

export class PagesFirst {
  readonly #marks: MemoryMarks;
  #wasTight = false;

  constructor(marks: MemoryMarks) {
    this.#marks = marks;
  }

  /** Whether all pages have to go now. */
  look(reading: MemoryReading): boolean {
    const stage = stageOf(reading, this.#marks);
    const before = this.#wasTight;
    this.#wasTight = stage >= STAGE.veryTight;
    return stage === STAGE.emergency || (before && this.#wasTight);
  }
}
