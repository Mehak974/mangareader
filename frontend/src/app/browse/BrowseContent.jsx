"use client";

import React, { useState, useEffect, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useApp } from "@/context/AppContext";
import { getMangaList, isExplicitNSFW } from "@/utils/anilist";
import MangaCard from "@/components/MangaCard";
import MangaSkeleton from "@/components/MangaSkeleton";
import Footer from "@/components/Footer";

const ANILIST_GENRES = [
  "All",
  "Action",
  "Adventure",
  "Comedy",
  "Drama",
  "Ecchi",
  "Fantasy",
  "Horror",
  "Mahou Shoujo",
  "Mecha",
  "Music",
  "Mystery",
  "Psychological",
  "Romance",
  "Sci-Fi",
  "Slice of Life",
  "Sports",
  "Supernatural",
  "Thriller",
  "Age Gap",
  "Age Regression",
  "Afterlife",
  "Adoption",
  "Acting",
  "Cheating",
];

export default function BrowseContent({ initialData, initialParams }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { searchQuery, setSearchQuery, isNSFW } = useApp();
  const applyNsfwFilter = (list) => list;

  const [sort, setSort] = useState(() => {
    const p = initialParams?.sort;
    if (p === "latest") return "New Releases";
    if (p === "completed") return "Completed";
    return "Trending";
  });
  const [status, setStatus] = useState(() => {
    const st = (searchParams?.get("status") || "").toLowerCase();
    if (st === "ongoing" || st === "releasing") return "Ongoing";
    if (st === "completed" || st === "finished") return "Completed";
    return "All Statuses";
  });
  const [activeGenre, setActiveGenre] = useState(() => searchParams?.get("genre") || searchParams?.get("genres") || initialParams?.genre || "All");

  const [year, setYear] = useState(() => searchParams?.get("year") || "All");
  const [rating, setRating] = useState(() => searchParams?.get("rating") || "All");
  const [country, setCountry] = useState(() => searchParams?.get("country") || searchParams?.get("countryOfOrigin") || initialParams?.country || "All");

  const [page, setPage] = useState(() => {
    const pInUrl = parseInt(searchParams?.get("page") || "1", 10);
    return pInUrl > 0 ? pInUrl : 1;
  });
  const [mangaList, setMangaList] = useState(initialData?.media || []);
  const [pageInfo, setPageInfo] = useState(
    initialData?.pageInfo || { currentPage: 1, lastPage: 1, hasNextPage: false }
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const perPage = 36;
  const isInitialRender = useRef(true);

  const changePage = (newPage) => {
    const targetPage = Math.max(1, newPage);
    setPage(targetPage);
    const params = new URLSearchParams(searchParams.toString());
    if (targetPage > 1) {
      params.set("page", String(targetPage));
    } else {
      params.delete("page");
    }
    router.push(`/browse?${params.toString()}`, { scroll: true });
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  // Sync URL params to state (for client-side navigation)
  useEffect(() => {
    const sortParam = (searchParams.get("sort") || "").toLowerCase();
    if (sortParam === "latest") setSort("New Releases");
    else if (sortParam === "completed") setSort("Completed");
    else if (sortParam === "top" || sortParam === "top-rated" || sortParam === "score_desc") setSort("Top Rated");
    else if (sortParam === "az" || sortParam === "a-z") setSort("A–Z");
    else if (sortParam === "trending" || sortParam === "popular") setSort("Trending");

    const stParam = (searchParams.get("status") || "").toLowerCase();
    if (stParam === "ongoing" || stParam === "releasing") setStatus("Ongoing");
    else if (stParam === "completed" || stParam === "finished") setStatus("Completed");
    else if (searchParams.has("status")) setStatus("All Statuses");

    const q = searchParams.get("q");
    if (q !== null) setSearchQuery(q);

    const genreParam = searchParams.get("genre") || searchParams.get("genres");
    if (genreParam) setActiveGenre(genreParam);

    const countryParam = searchParams.get("country") || searchParams.get("countryOfOrigin");
    if (countryParam) setCountry(countryParam);

    const yearParam = searchParams.get("year");
    if (yearParam) setYear(yearParam);

    const ratingParam = searchParams.get("rating");
    if (ratingParam) setRating(ratingParam);

    const pageParam = parseInt(searchParams.get("page") || "1", 10);
    const targetPage = pageParam > 0 ? pageParam : 1;
    if (targetPage !== page) {
      setPage(targetPage);
    }
  }, [searchParams, setSearchQuery]);

  const urlSyncMountRef = useRef(true);
  // Sync state -> URL whenever any filter or page changes
  useEffect(() => {
    if (urlSyncMountRef.current) {
      urlSyncMountRef.current = false;
      return;
    }
    const params = new URLSearchParams();
    if (activeGenre && activeGenre !== "All") params.set("genre", activeGenre);
    if (country && country !== "All") params.set("country", country);
    if (status && status !== "All Statuses") params.set("status", status);
    if (sort === "New Releases") params.set("sort", "latest");
    else if (sort === "Top Rated") params.set("sort", "top");
    else if (sort === "A–Z") params.set("sort", "az");
    else if (sort === "Completed") params.set("sort", "completed");
    if (year && year !== "All") params.set("year", year);
    if (rating && rating !== "All") params.set("rating", rating);
    if (searchQuery && searchQuery.trim()) params.set("q", searchQuery.trim());
    if (page > 1) params.set("page", String(page));

    const qs = params.toString();
    const nextUrl = qs ? `/browse?${qs}` : "/browse";
    const currentQs = searchParams.toString();
    const currentUrl = currentQs ? `/browse?${currentQs}` : "/browse";
    if (nextUrl !== currentUrl) {
      router.replace(nextUrl, { scroll: false });
    }
  }, [sort, status, activeGenre, year, rating, country, searchQuery, page, router, searchParams]);

  const filterMountRef = useRef(true);
  // Reset to page 1 when any filter changes (after initial mount)
  useEffect(() => {
    if (filterMountRef.current) {
      filterMountRef.current = false;
      return;
    }
    setPage(1);
  }, [sort, status, activeGenre, year, rating, country, searchQuery, perPage]);

  // Fetch manga on filter or page changes
  useEffect(() => {
    // On first render, if SSR already provided data, skip the client fetch entirely
    if (isInitialRender.current) {
      isInitialRender.current = false;
      if (mangaList.length > 0) return;
    }

    let activeSort = ["TRENDING_DESC", "POPULARITY_DESC"];
    if (sort === "Top Rated") activeSort = ["SCORE_DESC", "POPULARITY_DESC"];
    else if (sort === "New Releases") activeSort = ["ID_DESC"];
    else if (sort === "A–Z") activeSort = ["TITLE_ROMAJI"];

    let activeStatus = undefined;
    if (status === "Ongoing") activeStatus = "RELEASING";
    else if (status === "Completed") activeStatus = "FINISHED";

    const fetchVariables = {
      page,
      perPage,
      status: activeStatus,
    };
    if (activeGenre !== "All") fetchVariables.genre = activeGenre;
    if (searchQuery.trim()) {
      fetchVariables.search = searchQuery.trim();
    } else {
      fetchVariables.sort = activeSort;
    }
    if (country !== "All") fetchVariables.countryOfOrigin = country;
    if (year !== "All") {
      fetchVariables.startDate_greater = parseInt(`${year}0000`);
      fetchVariables.startDate_lesser = parseInt(`${year}1232`);
    }
    if (rating !== "All") {
      fetchVariables.averageScore_greater = parseInt(parseFloat(rating) * 20);
    }

    setLoading(true);
    getMangaList(fetchVariables)
      .then((res) => {
        if (res && res.media && res.media.length > 0) {
          setMangaList(applyNsfwFilter(res.media));
          if (res.pageInfo) setPageInfo(res.pageInfo);
          setError(null);
        } else if (searchQuery.trim() || activeGenre !== "All" || status !== "All Statuses" || year !== "All" || rating !== "All" || country !== "All") {
          // User applied filters that genuinely returned 0 results
          setMangaList([]);
          setPageInfo({ currentPage: page, lastPage: 1, hasNextPage: false, total: 0 });
          setError(null);
        }
        // If default filters returned empty (API down), keep whatever we have
        setLoading(false);
      })
      .catch(() => {
        // On error, never wipe existing data
        setLoading(false);
      });
  }, [page, sort, status, activeGenre, year, rating, country, searchQuery, perPage]);

  const handleGenreTagClick = (g) => {
    setActiveGenre(g);
  };

  const handleResetFilters = () => {
    setSort("Trending");
    setStatus("All Statuses");
    setActiveGenre("All");
    setYear("All");
    setRating("All");
    setCountry("All");
  };

  const buildPageRange = (cur, total) => {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    if (cur <= 4) return [1, 2, 3, 4, 5, "...", total];
    if (cur >= total - 3) return [1, "...", total - 4, total - 3, total - 2, total - 1, total];
    return [1, "...", cur - 1, cur, cur + 1, "...", total];
  };

  return (
    <div>
      <div className="browse-hero">
        <h1>Browse Manga</h1>

        {/* Advanced Filters Panel */}
        <div className="filters-grid">
          <div className="filter-group">
            <label htmlFor="sort-select">Sort</label>
            <select
              id="sort-select"
              className="filter-select"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option>Trending</option>
              <option>Top Rated</option>
              <option>New Releases</option>
              <option>A–Z</option>
            </select>
          </div>

          <div className="filter-group">
            <label htmlFor="status-select">Status</label>
            <select
              id="status-select"
              className="filter-select"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option>All Statuses</option>
              <option>Ongoing</option>
              <option>Completed</option>
            </select>
          </div>

          <div className="filter-group">
            <label htmlFor="year-select">Year</label>
            <select
              id="year-select"
              className="filter-select"
              value={year}
              onChange={(e) => setYear(e.target.value)}
            >
              <option value="All">All Years</option>
              <option value="2026">2026</option>
              <option value="2025">2025</option>
              <option value="2024">2024</option>
              <option value="2023">2023</option>
              <option value="2022">2022</option>
              <option value="2021">2021</option>
              <option value="2020">2020</option>
            </select>
          </div>

          <div className="filter-group">
            <label htmlFor="rating-select">Min Rating</label>
            <select
              id="rating-select"
              className="filter-select"
              value={rating}
              onChange={(e) => setRating(e.target.value)}
            >
              <option value="All">Any Rating</option>
              <option value="4.5">★ 4.5+</option>
              <option value="4.0">★ 4.0+</option>
              <option value="3.5">★ 3.5+</option>
              <option value="3.0">★ 3.0+</option>
            </select>
          </div>

          <div className="filter-group">
            <label htmlFor="country-select">Origin</label>
            <select
              id="country-select"
              className="filter-select"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
            >
              <option value="All">Any Country</option>
              <option value="JP">Japan</option>
              <option value="KR">Korea</option>
              <option value="CN">China</option>
            </select>
          </div>

          <div className="filter-group" style={{ display: "flex", alignItems: "flex-end" }}>
            <button
              className="btn btn-s"
              onClick={handleResetFilters}
              style={{ width: "100%", height: "38px", display: "flex", alignItems: "center", justifyContent: "center" }}
            >
              Reset Filters
            </button>
          </div>
        </div>

        {/* Genres tag list */}
        <div style={{ display: "flex", gap: "8px", overflowX: "auto", paddingBottom: "4px", width: "100%" }}>
          {ANILIST_GENRES.map((g) => (
            <button
              key={g}
              className={`f-tag ${activeGenre === g ? "on" : ""}`}
              onClick={() => handleGenreTagClick(g)}
              style={{ flexShrink: 0 }}
            >
              {g}
            </button>
          ))}
        </div>
      </div>
      <div className="section" style={{ minHeight: "400px" }}>
        {loading && !mangaList.length ? (
          <div className="manga-grid browse-grid">
            <MangaSkeleton count={36} />
          </div>
        ) : error && !mangaList.length ? (
          <div style={{ textAlign: "center", padding: "60px 20px" }}>
            <h3 style={{ color: "var(--red)", marginBottom: "12px" }}>Unable to load manga</h3>
            <p style={{ color: "var(--text3)", marginBottom: "16px" }}>{error}</p>
            <button className="btn btn-p" onClick={() => window.location.reload()}>
              Retry
            </button>
          </div>
        ) : mangaList.length ? (
          <>
            {error && (
              <div
                style={{
                  textAlign: "center",
                  padding: "8px",
                  background: "var(--accent-bg)",
                  border: "1px solid var(--accent-border)",
                  borderRadius: "var(--r)",
                  marginBottom: "16px",
                }}
              >
                <span style={{ color: "var(--accent)", fontSize: "13px" }}>{error}</span>
              </div>
            )}

            <div className="manga-grid browse-grid">
              {mangaList.map((m, idx) => (
                <MangaCard key={m.id} manga={m} index={idx} />
              ))}
            </div>

            {/* Pagination Controls */}
            {pageInfo.lastPage > 1 && (
              <div className="ch-pagination" style={{ marginTop: "32px", justifyContent: "center" }}>
                <button
                  className="pg-btn"
                  onClick={() => changePage(Math.max(1, page - 1))}
                  disabled={page === 1}
                  aria-label="Previous page"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                    <path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                </button>

                {buildPageRange(page, pageInfo.lastPage).map((pg, idx) => {
                  if (pg === "...") {
                    return (
                      <span key={idx} className="pg-ellipsis">
                        …
                      </span>
                    );
                  }
                  return (
                    <button
                      key={idx}
                      className={`pg-btn ${pg === page ? "active" : ""}`}
                      onClick={() => changePage(pg)}
                    >
                      {pg}
                    </button>
                  );
                })}

                <button
                  className="pg-btn"
                  onClick={() => changePage(Math.min(pageInfo.lastPage, page + 1))}
                  disabled={page === pageInfo.lastPage}
                  aria-label="Next page"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                    <path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                </button>
                <span className="pg-info">
                  Page {page}/{pageInfo.lastPage}
                </span>
              </div>
            )}
          </>
        ) : (
          <div style={{ textAlign: "center", padding: "80px 20px", color: "var(--text3)" }}>
            <h3>No matches found</h3>
            <p style={{ marginTop: "8px", fontSize: "13px" }}>Try adjusting your filters or search query.</p>
          </div>
        )}
      </div>

      <Footer />
    </div>
  );
}
