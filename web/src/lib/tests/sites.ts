/**
 * Pages for the sites page that are not eval fixtures. They are listed first,
 * with a short note in place of the checks they would have as fixtures.
 */

/** A page to try the extension on, linked but not copied into the fixtures. */
export interface LinkedSite {
  readonly title: string;
  readonly url: string;
  /** One sentence on what the page's tables test. */
  readonly about: string;
}

export const LINKED_SITES: readonly LinkedSite[] = [
  {
    title: "RAND: A Million Random Digits with 100,000 Normal Deviates",
    url: "https://www.rand.org/pubs/monograph_reports/MR1418.html",
    about:
      "Fourteen tables from the tests RAND ran on its random digits: chi-square values, expected and observed counts, and probabilities, with digits 0 to 9 as column headers. It isn't one of the eval's pages, so it has no checks.",
  },
];
