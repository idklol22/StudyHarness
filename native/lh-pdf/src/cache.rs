//! A tiny least-recently-used page-image cache.
//!
//! Rendering is lazy: the background worker keeps only the pages near the
//! viewport. The cache holds raw RGBA frames (not `slint::Image`, which is not
//! `Send`), so it is pure and testable without the PDF engine or a UI thread.

use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedPage<T> {
    pub page: usize,
    pub image: T,
}

#[derive(Debug)]
pub struct PageCache<T> {
    capacity: usize,
    clock: u64,
    entries: HashMap<usize, (u64, T)>,
}

impl<T> PageCache<T> {
    pub fn new(capacity: usize) -> Self {
        Self { capacity, clock: 0, entries: HashMap::new() }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Insert or refresh a page, marking it most recently used. Returns the
    /// page that had to be evicted, if any.
    pub fn put(&mut self, page: usize, image: T) -> Option<CachedPage<T>> {
        if self.capacity == 0 {
            return Some(CachedPage { page, image });
        }
        self.clock = self.clock.wrapping_add(1);
        self.entries.insert(page, (self.clock, image));
        if self.entries.len() <= self.capacity {
            return None;
        }
        let victim = self
            .entries
            .iter()
            .min_by_key(|(_, (stamp, _))| *stamp)
            .map(|(page, _)| *page)?;
        self.entries.remove(&victim).map(|(_, image)| CachedPage { page: victim, image })
    }

    /// Fetch a page and promote it to most recently used.
    pub fn get(&mut self, page: usize) -> Option<&T> {
        self.clock = self.clock.wrapping_add(1);
        let stamp = self.clock;
        let entry = self.entries.get_mut(&page)?;
        entry.0 = stamp;
        Some(&entry.1)
    }

    /// Inspect without changing recency.
    pub fn peek(&self, page: usize) -> Option<&T> {
        self.entries.get(&page).map(|(_, image)| image)
    }

    pub fn contains(&self, page: usize) -> bool {
        self.entries.contains_key(&page)
    }

    pub fn remove(&mut self, page: usize) -> Option<T> {
        self.entries.remove(&page).map(|(_, image)| image)
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    /// Pages in least-recently-used order — useful for dropping stale work.
    pub fn pages_lru(&self) -> Vec<usize> {
        let mut pages: Vec<_> = self.entries.iter().map(|(page, (stamp, _))| (*stamp, *page)).collect();
        pages.sort_unstable();
        pages.into_iter().map(|(_, page)| page).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_newest_pages_within_capacity() {
        let mut cache = PageCache::new(2);
        assert_eq!(cache.put(1, "one"), None);
        assert_eq!(cache.put(2, "two"), None);
        assert_eq!(cache.get(1), Some(&"one"));
        assert_eq!(cache.put(3, "three").map(|evicted| evicted.page), Some(2));
        assert_eq!(cache.get(2), None);
        assert_eq!(cache.get(1), Some(&"one"));
        assert_eq!(cache.get(3), Some(&"three"));
    }

    #[test]
    fn a_read_refreshes_recency_instead_of_evicting_the_reader() {
        let mut cache = PageCache::new(2);
        cache.put(1, 10);
        cache.put(2, 20);
        assert_eq!(cache.get(1), Some(&10));
        assert_eq!(cache.put(3, 30).map(|evicted| evicted.page), Some(2));
        assert_eq!(cache.pages_lru(), vec![1, 3]);
    }

    #[test]
    fn replacing_a_page_does_not_evict_another() {
        let mut cache = PageCache::new(2);
        cache.put(1, 10);
        cache.put(2, 20);
        let evicted = cache.put(1, 11);
        assert_eq!(evicted, None);
        assert_eq!(cache.len(), 2);
        assert_eq!(cache.get(1), Some(&11));
    }

    #[test]
    fn a_zero_capacity_cache_keeps_nothing() {
        let mut cache = PageCache::new(0);
        let dropped = cache.put(7, "frame").unwrap();
        assert_eq!(dropped.page, 7);
        assert_eq!(dropped.image, "frame");
        assert!(cache.is_empty());
        assert_eq!(cache.get(7), None);
    }

    #[test]
    fn remove_and_clear_are_exact() {
        let mut cache = PageCache::new(3);
        for page in 1..=3 {
            cache.put(page, page * 10);
        }
        assert_eq!(cache.remove(2), Some(20));
        assert!(!cache.contains(2));
        cache.clear();
        assert!(cache.is_empty());
        assert_eq!(cache.pages_lru(), Vec::<usize>::new());
    }
}
