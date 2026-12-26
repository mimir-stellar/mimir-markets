/**
 * Dashboard pagination contract: input resolution, metadata and position
 * slicing must normalize hostile inputs and stay deterministic at the contract
 * boundaries (minimum, maximum and invalid page sizes).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DASHBOARD_MAX_PAGE_SIZE,
  DASHBOARD_MIN_PAGE_SIZE,
  DASHBOARD_PAGE_SIZE,
  buildDashboardPaginationMeta,
  paginateDashboardPositions,
  resolveDashboardPaginationInput,
} from "../../lib/dashboardSurface";

describe("resolveDashboardPaginationInput", () => {
  it("accepts the default page size", () => {
    assert.deepEqual(
      resolveDashboardPaginationInput({ page: 2, pageSize: DASHBOARD_PAGE_SIZE }),
      {
        page: 2,
        pageSize: DASHBOARD_PAGE_SIZE,
        offset: DASHBOARD_PAGE_SIZE,
        failure: "none",
      },
    );
  });

  it("accepts the minimum page size boundary", () => {
    assert.deepEqual(
      resolveDashboardPaginationInput({ page: 3, pageSize: DASHBOARD_MIN_PAGE_SIZE }),
      {
        page: 3,
        pageSize: DASHBOARD_MIN_PAGE_SIZE,
        offset: 2,
        failure: "none",
      },
    );
  });

  it("accepts the maximum page size boundary", () => {
    assert.deepEqual(
      resolveDashboardPaginationInput({ page: 2, pageSize: DASHBOARD_MAX_PAGE_SIZE }),
      {
        page: 2,
        pageSize: DASHBOARD_MAX_PAGE_SIZE,
        offset: DASHBOARD_MAX_PAGE_SIZE,
        failure: "none",
      },
    );
  });

  it("clamps a page size below the minimum to 1 and reports invalid-page-size", () => {
    for (const pageSize of [0, -1, -100]) {
      const resolved = resolveDashboardPaginationInput({ page: 2, pageSize });
      assert.equal(resolved.pageSize, DASHBOARD_MIN_PAGE_SIZE);
      assert.equal(resolved.page, 2);
      assert.equal(resolved.offset, 1);
      assert.equal(resolved.failure, "invalid-page-size");
    }
  });

  it("clamps a page size above the maximum to 100 and reports invalid-page-size", () => {
    for (const pageSize of [DASHBOARD_MAX_PAGE_SIZE + 1, 1_000]) {
      const resolved = resolveDashboardPaginationInput({ page: 2, pageSize });
      assert.equal(resolved.pageSize, DASHBOARD_MAX_PAGE_SIZE);
      assert.equal(resolved.page, 2);
      assert.equal(resolved.offset, DASHBOARD_MAX_PAGE_SIZE);
      assert.equal(resolved.failure, "invalid-page-size");
    }
  });

  it("falls back to the default page size for non-integer or non-finite sizes", () => {
    for (const pageSize of [1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const resolved = resolveDashboardPaginationInput({ page: 1, pageSize });
      assert.equal(resolved.pageSize, DASHBOARD_PAGE_SIZE);
      assert.equal(resolved.offset, 0);
      assert.equal(resolved.failure, "invalid-page-size");
    }
  });

  it("normalizes an invalid page to 1 and reports invalid-page", () => {
    for (const page of [0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const resolved = resolveDashboardPaginationInput({ page, pageSize: 10 });
      assert.equal(resolved.page, 1);
      assert.equal(resolved.offset, 0);
      assert.equal(resolved.failure, "invalid-page");
    }
  });

  it("reports invalid-page before invalid-page-size when both are invalid", () => {
    const resolved = resolveDashboardPaginationInput({ page: 0, pageSize: DASHBOARD_MAX_PAGE_SIZE + 1 });
    assert.equal(resolved.page, 1);
    assert.equal(resolved.pageSize, DASHBOARD_MAX_PAGE_SIZE);
    assert.equal(resolved.offset, 0);
    assert.equal(resolved.failure, "invalid-page");
  });
});

describe("buildDashboardPaginationMeta", () => {
  it("uses the minimum page size of 1", () => {
    assert.deepEqual(
      buildDashboardPaginationMeta(3, 2, DASHBOARD_MIN_PAGE_SIZE),
      {
        totalItems: 3,
        totalPages: 3,
        page: 2,
        pageSize: DASHBOARD_MIN_PAGE_SIZE,
        hasPrevious: true,
        hasNext: true,
      },
    );
  });

  it("uses the maximum page size of 100", () => {
    assert.deepEqual(
      buildDashboardPaginationMeta(250, 2, DASHBOARD_MAX_PAGE_SIZE),
      {
        totalItems: 250,
        totalPages: 3,
        page: 2,
        pageSize: DASHBOARD_MAX_PAGE_SIZE,
        hasPrevious: true,
        hasNext: true,
      },
    );
    const last = buildDashboardPaginationMeta(250, 3, DASHBOARD_MAX_PAGE_SIZE);
    assert.equal(last.totalPages, 3);
    assert.equal(last.page, 3);
    assert.equal(last.hasPrevious, true);
    assert.equal(last.hasNext, false);
  });

  it("normalizes a page size below the minimum to 1", () => {
    assert.deepEqual(
      buildDashboardPaginationMeta(5, 1, 0),
      {
        totalItems: 5,
        totalPages: 5,
        page: 1,
        pageSize: DASHBOARD_MIN_PAGE_SIZE,
        hasPrevious: false,
        hasNext: true,
      },
    );
  });

  it("normalizes a page size above the maximum to 100", () => {
    const meta = buildDashboardPaginationMeta(150, 1, DASHBOARD_MAX_PAGE_SIZE + 1);
    assert.equal(meta.pageSize, DASHBOARD_MAX_PAGE_SIZE);
    assert.equal(meta.totalPages, 2);
    assert.equal(meta.page, 1);
    assert.equal(meta.hasNext, true);
  });

  it("falls back to the default page size for invalid page sizes", () => {
    for (const pageSize of [1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const meta = buildDashboardPaginationMeta(25, 2, pageSize);
      assert.equal(meta.pageSize, DASHBOARD_PAGE_SIZE);
      assert.equal(meta.totalPages, 3);
      assert.equal(meta.page, 2);
      assert.equal(meta.hasPrevious, true);
      assert.equal(meta.hasNext, true);
    }
  });

  it("returns empty metadata for zero, negative or non-finite totals", () => {
    for (const totalItems of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 2.5]) {
      assert.deepEqual(
        buildDashboardPaginationMeta(totalItems, 4, DASHBOARD_PAGE_SIZE),
        {
          totalItems: 0,
          totalPages: 0,
          page: 1,
          pageSize: DASHBOARD_PAGE_SIZE,
          hasPrevious: false,
          hasNext: false,
        },
      );
    }
  });

  it("clamps an out-of-range page to the last page", () => {
    const meta = buildDashboardPaginationMeta(21, 99, 10);
    assert.equal(meta.totalPages, 3);
    assert.equal(meta.page, 3);
    assert.equal(meta.hasPrevious, true);
    assert.equal(meta.hasNext, false);
  });

  it("normalizes an invalid page to 1", () => {
    for (const page of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const meta = buildDashboardPaginationMeta(25, page, 10);
      assert.equal(meta.page, 1);
      assert.equal(meta.hasPrevious, false);
      assert.equal(meta.hasNext, true);
    }
  });

  it("handles exact page boundaries without an extra page", () => {
    const exact = buildDashboardPaginationMeta(20, 2, 10);
    assert.equal(exact.totalPages, 2);
    assert.equal(exact.hasNext, false);
    assert.equal(exact.hasPrevious, true);

    const oneMore = buildDashboardPaginationMeta(21, 2, 10);
    assert.equal(oneMore.totalPages, 3);
    assert.equal(oneMore.hasNext, true);
  });
});

describe("paginateDashboardPositions", () => {
  it("returns empty items and empty metadata for an empty list", () => {
    for (const pageSize of [DASHBOARD_MIN_PAGE_SIZE, DASHBOARD_PAGE_SIZE, DASHBOARD_MAX_PAGE_SIZE]) {
      const result = paginateDashboardPositions([], 1, pageSize);
      assert.deepEqual(result.items, []);
      assert.deepEqual(result.meta, {
        totalItems: 0,
        totalPages: 0,
        page: 1,
        pageSize,
        hasPrevious: false,
        hasNext: false,
      });
    }
  });

  it("returns the first page and the last partial page of a list", () => {
    const items = [1, 2, 3, 4, 5, 6, 7];

    const first = paginateDashboardPositions(items, 1, 3);
    assert.deepEqual(first.items, [1, 2, 3]);
    assert.equal(first.meta.totalPages, 3);
    assert.equal(first.meta.page, 1);
    assert.equal(first.meta.hasPrevious, false);
    assert.equal(first.meta.hasNext, true);

    const last = paginateDashboardPositions(items, 3, 3);
    assert.deepEqual(last.items, [7]);
    assert.deepEqual(last.meta, {
      totalItems: 7,
      totalPages: 3,
      page: 3,
      pageSize: 3,
      hasPrevious: true,
      hasNext: false,
    });
  });

  it("clamps a page past the end to the last partial page", () => {
    const result = paginateDashboardPositions([1, 2, 3, 4, 5, 6, 7], 99, 3);
    assert.deepEqual(result.items, [7]);
    assert.equal(result.meta.page, 3);
    assert.equal(result.meta.totalPages, 3);
  });

  it("normalizes invalid page and page size inputs", () => {
    const items = [1, 2, 3, 4];

    const badPage = paginateDashboardPositions(items, 0, 2);
    assert.deepEqual(badPage.items, [1, 2]);
    assert.equal(badPage.meta.page, 1);

    const belowMin = paginateDashboardPositions(items, 2, 0);
    assert.deepEqual(belowMin.items, [2]);
    assert.equal(belowMin.meta.pageSize, DASHBOARD_MIN_PAGE_SIZE);
    assert.equal(belowMin.meta.totalPages, 4);

    const aboveMax = paginateDashboardPositions(items, 1, DASHBOARD_MAX_PAGE_SIZE + 1);
    assert.deepEqual(aboveMax.items, items);
    assert.equal(aboveMax.meta.pageSize, DASHBOARD_MAX_PAGE_SIZE);
    assert.equal(aboveMax.meta.totalPages, 1);
  });

  it("does not mutate the source list", () => {
    const source = Object.freeze([1, 2, 3, 4, 5]);
    const result = paginateDashboardPositions(source, 2, 2);
    assert.deepEqual(result.items, [3, 4]);
    assert.deepEqual(source, [1, 2, 3, 4, 5]);
    assert.notEqual(result.items, source);
  });
});
