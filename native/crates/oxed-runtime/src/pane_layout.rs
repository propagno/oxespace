//! Binary split-tree workspace layout engine (`oxed-runtime`).
//!
//! Models nested horizontal and vertical pane splits, deterministic rectangle
//! projection with minimum pane-size enforcement, split ratio clamping,
//! parent-collapsing pane closure, and geometric directional focus navigation.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fmt;

/// Minimum allowed split ratio for any divider.
pub const MIN_SPLIT_RATIO: f64 = 0.1;
/// Maximum allowed split ratio for any divider.
pub const MAX_SPLIT_RATIO: f64 = 0.9;

const GEOMETRY_EPSILON: f64 = 1e-6;

/// Axis along which a pane is divided.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SplitDirection {
    /// Places `first` on the left and `second` on the right (divides width).
    Horizontal,
    /// Places `first` on top and `second` on the bottom (divides height).
    Vertical,
}

/// Cardinal direction for geometric focus movement between panes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FocusDirection {
    Left,
    Right,
    Up,
    Down,
}

/// Computed layout rectangle for a single leaf pane in viewport coordinates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PaneRect {
    pub pane_id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl PaneRect {
    /// Right edge (`x + width`).
    #[inline]
    pub fn right(&self) -> f64 {
        self.x + self.width
    }

    /// Bottom edge (`y + height`).
    #[inline]
    pub fn bottom(&self) -> f64 {
        self.y + self.height
    }

    /// Horizontal center (`x + width / 2`).
    #[inline]
    pub fn center_x(&self) -> f64 {
        self.x + self.width * 0.5
    }

    /// Vertical center (`y + height / 2`).
    #[inline]
    pub fn center_y(&self) -> f64 {
        self.y + self.height * 0.5
    }
}

/// Errors returned by layout tree mutations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "error", content = "detail", rename_all = "snake_case")]
pub enum LayoutError {
    EmptyPaneId,
    PaneNotFound(String),
    DuplicatePaneId(String),
    SplitNotFound(String),
    CannotCloseLastPane(String),
    InvalidRatio(String),
}

impl fmt::Display for LayoutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LayoutError::EmptyPaneId => write!(f, "pane id must not be empty"),
            LayoutError::PaneNotFound(id) => write!(f, "pane not found: {id}"),
            LayoutError::DuplicatePaneId(id) => write!(f, "duplicate pane id: {id}"),
            LayoutError::SplitNotFound(id) => write!(f, "split not found: {id}"),
            LayoutError::CannotCloseLastPane(id) => {
                write!(f, "cannot close the last remaining pane: {id}")
            }
            LayoutError::InvalidRatio(msg) => write!(f, "invalid split ratio: {msg}"),
        }
    }
}

impl std::error::Error for LayoutError {}

/// A node in the binary split layout tree.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PaneNode {
    Leaf {
        pane_id: String,
    },
    Split {
        split_id: String,
        direction: SplitDirection,
        ratio: f64,
        first: Box<PaneNode>,
        second: Box<PaneNode>,
    },
}

/// Binary split-tree layout engine for workspace panes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PaneTree {
    root: PaneNode,
    next_split_seq: u64,
}

impl PaneTree {
    /// Creates a new layout tree containing a single root pane.
    pub fn new(root_pane_id: impl Into<String>) -> Self {
        Self {
            root: PaneNode::Leaf {
                pane_id: root_pane_id.into(),
            },
            next_split_seq: 1,
        }
    }

    /// Returns a reference to the root node of the layout tree.
    pub fn root(&self) -> &PaneNode {
        &self.root
    }

    /// Returns all leaf pane IDs in deterministic depth-first (`first` before `second`) order.
    pub fn pane_ids(&self) -> Vec<String> {
        let mut ids = Vec::new();
        collect_pane_ids(&self.root, &mut ids);
        ids
    }

    /// Returns all split node IDs in deterministic depth-first pre-order.
    pub fn split_ids(&self) -> Vec<String> {
        let mut ids = Vec::new();
        collect_split_ids(&self.root, &mut ids);
        ids
    }

    /// Returns the total number of leaf panes currently in the tree.
    pub fn pane_count(&self) -> usize {
        count_panes(&self.root)
    }

    /// Returns `true` if a leaf with `pane_id` exists in the tree.
    pub fn contains_pane(&self, pane_id: &str) -> bool {
        node_contains_pane(&self.root, pane_id)
    }

    /// Splits the leaf `target_id` into a new `Split` node containing `target_id` as `first`
    /// and `new_pane_id` as `second`.
    ///
    /// `ratio` is clamped to `[MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]` (`[0.1, 0.9]`).
    /// Returns the generated `split_id` on success.
    pub fn split_pane(
        &mut self,
        target_id: &str,
        new_pane_id: impl Into<String>,
        direction: SplitDirection,
        ratio: f64,
    ) -> Result<String, LayoutError> {
        let new_id = new_pane_id.into();
        if new_id.trim().is_empty() {
            return Err(LayoutError::EmptyPaneId);
        }
        if !ratio.is_finite() {
            return Err(LayoutError::InvalidRatio(format!("{ratio}")));
        }
        if self.contains_pane(&new_id) {
            return Err(LayoutError::DuplicatePaneId(new_id));
        }
        if !self.contains_pane(target_id) {
            return Err(LayoutError::PaneNotFound(target_id.to_string()));
        }

        let clamped_ratio = clamp_ratio(ratio);
        let split_id = format!("split-{}", self.next_split_seq);
        self.next_split_seq += 1;

        let replaced = split_node(
            &mut self.root,
            target_id,
            &split_id,
            new_id,
            direction,
            clamped_ratio,
        );
        debug_assert!(replaced);

        Ok(split_id)
    }

    /// Closes `pane_id` and collapses its parent split so the surviving sibling
    /// takes the parent's place cleanly.
    ///
    /// Returns [`LayoutError::CannotCloseLastPane`] if `pane_id` is the only pane in the tree.
    pub fn close_pane(&mut self, pane_id: &str) -> Result<(), LayoutError> {
        if let PaneNode::Leaf { pane_id: root_id } = &self.root {
            return if root_id == pane_id {
                Err(LayoutError::CannotCloseLastPane(pane_id.to_string()))
            } else {
                Err(LayoutError::PaneNotFound(pane_id.to_string()))
            };
        }

        if !self.contains_pane(pane_id) {
            return Err(LayoutError::PaneNotFound(pane_id.to_string()));
        }

        let placeholder = PaneNode::Leaf {
            pane_id: String::new(),
        };
        let old_root = std::mem::replace(&mut self.root, placeholder);
        let (new_root, removed) = remove_pane_from_node(old_root, pane_id);
        debug_assert!(removed);
        self.root = new_root;
        Ok(())
    }

    /// Updates the split ratio for `split_id`, clamping `new_ratio` to `[0.1, 0.9]`.
    /// Returns the applied (clamped) ratio.
    pub fn resize_split(&mut self, split_id: &str, new_ratio: f64) -> Result<f64, LayoutError> {
        if !new_ratio.is_finite() {
            return Err(LayoutError::InvalidRatio(format!("{new_ratio}")));
        }
        let clamped = clamp_ratio(new_ratio);
        if update_split_ratio(&mut self.root, split_id, clamped) {
            Ok(clamped)
        } else {
            Err(LayoutError::SplitNotFound(split_id.to_string()))
        }
    }

    /// Projects every leaf pane into concrete viewport rectangles within `(0, 0, width, height)`,
    /// enforcing `min_pane_size` along both axes whenever viewport space permits.
    pub fn compute_rects(&self, width: f64, height: f64, min_pane_size: f64) -> Vec<PaneRect> {
        let safe_w = if width.is_finite() && width > 0.0 {
            width
        } else {
            0.0
        };
        let safe_h = if height.is_finite() && height > 0.0 {
            height
        } else {
            0.0
        };
        let safe_min = if min_pane_size.is_finite() && min_pane_size > 0.0 {
            min_pane_size
        } else {
            0.0
        };

        let mut rects = Vec::with_capacity(self.pane_count());
        layout_node(&self.root, 0.0, 0.0, safe_w, safe_h, safe_min, &mut rects);
        rects
    }

    /// Finds the nearest overlapping neighbor pane in `direction` from `current_pane_id`
    /// within a viewport of size `(width, height)`.
    pub fn move_focus(
        &self,
        current_pane_id: &str,
        direction: FocusDirection,
        width: f64,
        height: f64,
    ) -> Option<String> {
        let rects = self.compute_rects(width, height, 0.0);
        let current = rects.iter().find(|r| r.pane_id == current_pane_id)?;

        let mut best: Option<(&PaneRect, f64, f64, f64)> = None;

        for cand in &rects {
            if cand.pane_id == current.pane_id {
                continue;
            }

            let candidate_metrics = match direction {
                FocusDirection::Right => {
                    if cand.x + GEOMETRY_EPSILON < current.right() {
                        None
                    } else {
                        let overlap =
                            current.bottom().min(cand.bottom()) - current.y.max(cand.y);
                        if overlap > GEOMETRY_EPSILON {
                            let primary = (cand.x - current.right()).max(0.0);
                            let secondary = (cand.center_y() - current.center_y()).abs();
                            Some((primary, secondary, overlap))
                        } else {
                            None
                        }
                    }
                }
                FocusDirection::Left => {
                    if cand.right() - GEOMETRY_EPSILON > current.x {
                        None
                    } else {
                        let overlap =
                            current.bottom().min(cand.bottom()) - current.y.max(cand.y);
                        if overlap > GEOMETRY_EPSILON {
                            let primary = (current.x - cand.right()).max(0.0);
                            let secondary = (cand.center_y() - current.center_y()).abs();
                            Some((primary, secondary, overlap))
                        } else {
                            None
                        }
                    }
                }
                FocusDirection::Down => {
                    if cand.y + GEOMETRY_EPSILON < current.bottom() {
                        None
                    } else {
                        let overlap =
                            current.right().min(cand.right()) - current.x.max(cand.x);
                        if overlap > GEOMETRY_EPSILON {
                            let primary = (cand.y - current.bottom()).max(0.0);
                            let secondary = (cand.center_x() - current.center_x()).abs();
                            Some((primary, secondary, overlap))
                        } else {
                            None
                        }
                    }
                }
                FocusDirection::Up => {
                    if cand.bottom() - GEOMETRY_EPSILON > current.y {
                        None
                    } else {
                        let overlap =
                            current.right().min(cand.right()) - current.x.max(cand.x);
                        if overlap > GEOMETRY_EPSILON {
                            let primary = (current.y - cand.bottom()).max(0.0);
                            let secondary = (cand.center_x() - current.center_x()).abs();
                            Some((primary, secondary, overlap))
                        } else {
                            None
                        }
                    }
                }
            };

            let Some((primary, secondary, overlap)) = candidate_metrics else {
                continue;
            };

            let is_better = match best {
                None => true,
                Some((best_rect, best_primary, best_secondary, best_overlap)) => {
                    compare_focus_candidates(
                        (primary, secondary, overlap, &cand.pane_id),
                        (best_primary, best_secondary, best_overlap, &best_rect.pane_id),
                    ) == Ordering::Less
                }
            };

            if is_better {
                best = Some((cand, primary, secondary, overlap));
            }
        }

        best.map(|(rect, _, _, _)| rect.pane_id.clone())
    }
}

fn clamp_ratio(ratio: f64) -> f64 {
    ratio.clamp(MIN_SPLIT_RATIO, MAX_SPLIT_RATIO)
}

fn compare_focus_candidates(a: (f64, f64, f64, &str), b: (f64, f64, f64, &str)) -> Ordering {
    // 1. Prefer smallest edge-to-edge gap along the movement axis.
    if (a.0 - b.0).abs() > GEOMETRY_EPSILON {
        return a.0.total_cmp(&b.0);
    }
    // 2. Prefer closest perpendicular center alignment.
    if (a.1 - b.1).abs() > GEOMETRY_EPSILON {
        return a.1.total_cmp(&b.1);
    }
    // 3. Prefer larger perpendicular overlap.
    if (a.2 - b.2).abs() > GEOMETRY_EPSILON {
        return b.2.total_cmp(&a.2);
    }
    // 4. Deterministic fallback by pane ID.
    a.3.cmp(b.3)
}

fn collect_pane_ids(node: &PaneNode, out: &mut Vec<String>) {
    match node {
        PaneNode::Leaf { pane_id } => out.push(pane_id.clone()),
        PaneNode::Split { first, second, .. } => {
            collect_pane_ids(first, out);
            collect_pane_ids(second, out);
        }
    }
}

fn collect_split_ids(node: &PaneNode, out: &mut Vec<String>) {
    if let PaneNode::Split {
        split_id,
        first,
        second,
        ..
    } = node
    {
        out.push(split_id.clone());
        collect_split_ids(first, out);
        collect_split_ids(second, out);
    }
}

fn count_panes(node: &PaneNode) -> usize {
    match node {
        PaneNode::Leaf { .. } => 1,
        PaneNode::Split { first, second, .. } => count_panes(first) + count_panes(second),
    }
}

fn node_contains_pane(node: &PaneNode, target_id: &str) -> bool {
    match node {
        PaneNode::Leaf { pane_id } => pane_id == target_id,
        PaneNode::Split { first, second, .. } => {
            node_contains_pane(first, target_id) || node_contains_pane(second, target_id)
        }
    }
}

fn split_node(
    node: &mut PaneNode,
    target_id: &str,
    split_id: &str,
    new_pane_id: String,
    direction: SplitDirection,
    ratio: f64,
) -> bool {
    match node {
        PaneNode::Leaf { pane_id } if pane_id == target_id => {
            let existing = PaneNode::Leaf {
                pane_id: pane_id.clone(),
            };
            let added = PaneNode::Leaf {
                pane_id: new_pane_id,
            };
            *node = PaneNode::Split {
                split_id: split_id.to_string(),
                direction,
                ratio,
                first: Box::new(existing),
                second: Box::new(added),
            };
            true
        }
        PaneNode::Leaf { .. } => false,
        PaneNode::Split { first, second, .. } => {
            if node_contains_pane(first, target_id) {
                split_node(first, target_id, split_id, new_pane_id, direction, ratio)
            } else {
                split_node(second, target_id, split_id, new_pane_id, direction, ratio)
            }
        }
    }
}

fn remove_pane_from_node(node: PaneNode, target_id: &str) -> (PaneNode, bool) {
    match node {
        PaneNode::Leaf { pane_id } => (PaneNode::Leaf { pane_id }, false),
        PaneNode::Split {
            split_id,
            direction,
            ratio,
            first,
            second,
        } => {
            if matches!(&*first, PaneNode::Leaf { pane_id } if pane_id == target_id) {
                return (*second, true);
            }
            if matches!(&*second, PaneNode::Leaf { pane_id } if pane_id == target_id) {
                return (*first, true);
            }

            let (new_first, removed_first) = remove_pane_from_node(*first, target_id);
            if removed_first {
                return (
                    PaneNode::Split {
                        split_id,
                        direction,
                        ratio,
                        first: Box::new(new_first),
                        second,
                    },
                    true,
                );
            }

            let (new_second, removed_second) = remove_pane_from_node(*second, target_id);
            (
                PaneNode::Split {
                    split_id,
                    direction,
                    ratio,
                    first: Box::new(new_first),
                    second: Box::new(new_second),
                },
                removed_second,
            )
        }
    }
}

fn update_split_ratio(node: &mut PaneNode, target_split_id: &str, clamped_ratio: f64) -> bool {
    match node {
        PaneNode::Leaf { .. } => false,
        PaneNode::Split {
            split_id,
            ratio,
            first,
            second,
            ..
        } => {
            if split_id == target_split_id {
                *ratio = clamped_ratio;
                true
            } else {
                update_split_ratio(first, target_split_id, clamped_ratio)
                    || update_split_ratio(second, target_split_id, clamped_ratio)
            }
        }
    }
}

fn min_required_extent(node: &PaneNode, axis: SplitDirection, min_pane_size: f64) -> f64 {
    if min_pane_size <= 0.0 {
        return 0.0;
    }
    match node {
        PaneNode::Leaf { .. } => min_pane_size,
        PaneNode::Split {
            direction,
            first,
            second,
            ..
        } => {
            let a = min_required_extent(first, axis, min_pane_size);
            let b = min_required_extent(second, axis, min_pane_size);
            if *direction == axis {
                a + b
            } else {
                a.max(b)
            }
        }
    }
}

fn partition_extent(
    total: f64,
    ratio: f64,
    min_first: f64,
    min_second: f64,
) -> (f64, f64) {
    if total <= 0.0 {
        return (0.0, 0.0);
    }
    let desired = total * clamp_ratio(ratio);
    let required = min_first + min_second;
    let first_size = if required <= 0.0 {
        desired
    } else if total >= required {
        desired.clamp(min_first, total - min_second)
    } else {
        // Viewport is smaller than the sum of minimum sizes: scale proportionally.
        total * (min_first / required)
    };
    let second_size = (total - first_size).max(0.0);
    (first_size, second_size)
}

fn layout_node(
    node: &PaneNode,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    min_pane_size: f64,
    out: &mut Vec<PaneRect>,
) {
    match node {
        PaneNode::Leaf { pane_id } => {
            out.push(PaneRect {
                pane_id: pane_id.clone(),
                x,
                y,
                width,
                height,
            });
        }
        PaneNode::Split {
            direction,
            ratio,
            first,
            second,
            ..
        } => match direction {
            SplitDirection::Horizontal => {
                let min_first = min_required_extent(first, SplitDirection::Horizontal, min_pane_size);
                let min_second =
                    min_required_extent(second, SplitDirection::Horizontal, min_pane_size);
                let (first_w, second_w) = partition_extent(width, *ratio, min_first, min_second);
                layout_node(first, x, y, first_w, height, min_pane_size, out);
                layout_node(second, x + first_w, y, second_w, height, min_pane_size, out);
            }
            SplitDirection::Vertical => {
                let min_first = min_required_extent(first, SplitDirection::Vertical, min_pane_size);
                let min_second =
                    min_required_extent(second, SplitDirection::Vertical, min_pane_size);
                let (first_h, second_h) = partition_extent(height, *ratio, min_first, min_second);
                layout_node(first, x, y, width, first_h, min_pane_size, out);
                layout_node(second, x, y + first_h, width, second_h, min_pane_size, out);
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_approx(actual: f64, expected: f64) {
        assert!(
            (actual - expected).abs() < 1e-6,
            "expected {expected}, got {actual}"
        );
    }

    #[test]
    fn single_pane_layout_and_cannot_close_last() {
        let mut tree = PaneTree::new("main");
        assert_eq!(tree.pane_ids(), vec!["main"]);
        assert_eq!(tree.pane_count(), 1);
        assert!(tree.split_ids().is_empty());

        let rects = tree.compute_rects(1200.0, 800.0, 100.0);
        assert_eq!(rects.len(), 1);
        assert_eq!(rects[0].pane_id, "main");
        assert_approx(rects[0].x, 0.0);
        assert_approx(rects[0].y, 0.0);
        assert_approx(rects[0].width, 1200.0);
        assert_approx(rects[0].height, 800.0);

        assert_eq!(
            tree.close_pane("main"),
            Err(LayoutError::CannotCloseLastPane("main".to_string()))
        );
        assert_eq!(
            tree.close_pane("missing"),
            Err(LayoutError::PaneNotFound("missing".to_string()))
        );
    }

    #[test]
    fn nested_splits_compute_exact_rects() {
        let mut tree = PaneTree::new("left");
        let s1 = tree
            .split_pane("left", "right-top", SplitDirection::Horizontal, 0.25)
            .expect("horizontal split");
        let s2 = tree
            .split_pane("right-top", "right-bottom", SplitDirection::Vertical, 0.6)
            .expect("vertical split");

        assert_eq!(s1, "split-1");
        assert_eq!(s2, "split-2");
        assert_eq!(tree.pane_ids(), vec!["left", "right-top", "right-bottom"]);

        let rects = tree.compute_rects(1000.0, 500.0, 50.0);
        assert_eq!(rects.len(), 3);

        // left: (0, 0, 250, 500)
        assert_eq!(rects[0].pane_id, "left");
        assert_approx(rects[0].x, 0.0);
        assert_approx(rects[0].y, 0.0);
        assert_approx(rects[0].width, 250.0);
        assert_approx(rects[0].height, 500.0);

        // right-top: (250, 0, 750, 300)
        assert_eq!(rects[1].pane_id, "right-top");
        assert_approx(rects[1].x, 250.0);
        assert_approx(rects[1].y, 0.0);
        assert_approx(rects[1].width, 750.0);
        assert_approx(rects[1].height, 300.0);

        // right-bottom: (250, 300, 750, 200)
        assert_eq!(rects[2].pane_id, "right-bottom");
        assert_approx(rects[2].x, 250.0);
        assert_approx(rects[2].y, 300.0);
        assert_approx(rects[2].width, 750.0);
        assert_approx(rects[2].height, 200.0);
    }

    #[test]
    fn close_pane_collapses_parent_split_cleanly() {
        let mut tree = PaneTree::new("a");
        tree.split_pane("a", "b", SplitDirection::Horizontal, 0.5)
            .unwrap();
        tree.split_pane("b", "c", SplitDirection::Vertical, 0.5)
            .unwrap();
        assert_eq!(tree.pane_ids(), vec!["a", "b", "c"]);
        assert_eq!(tree.split_ids().len(), 2);

        // Closing "b" collapses the vertical split, leaving "c" directly under root split.
        tree.close_pane("b").unwrap();
        assert_eq!(tree.pane_ids(), vec!["a", "c"]);
        assert_eq!(tree.split_ids().len(), 1);

        let rects = tree.compute_rects(1000.0, 600.0, 50.0);
        assert_eq!(rects.len(), 2);
        assert_approx(rects[0].width, 500.0);
        assert_approx(rects[1].x, 500.0);
        assert_approx(rects[1].width, 500.0);
        assert_approx(rects[1].height, 600.0);

        // Closing "a" collapses root split down to a single Leaf("c").
        tree.close_pane("a").unwrap();
        assert_eq!(tree.pane_ids(), vec!["c"]);
        assert!(tree.split_ids().is_empty());
        assert_eq!(
            tree.root(),
            &PaneNode::Leaf {
                pane_id: "c".to_string()
            }
        );
    }

    #[test]
    fn resize_split_clamps_ratio_and_validates_inputs() {
        let mut tree = PaneTree::new("p1");
        let split_id = tree
            .split_pane("p1", "p2", SplitDirection::Horizontal, 0.01)
            .unwrap();

        // Initial split clamped 0.01 -> 0.1
        let rects = tree.compute_rects(1000.0, 400.0, 0.0);
        assert_approx(rects[0].width, 100.0);

        let applied_high = tree.resize_split(&split_id, 0.99).unwrap();
        assert_approx(applied_high, MAX_SPLIT_RATIO);
        let rects = tree.compute_rects(1000.0, 400.0, 0.0);
        assert_approx(rects[0].width, 900.0);
        assert_approx(rects[1].width, 100.0);

        let applied_low = tree.resize_split(&split_id, -5.0).unwrap();
        assert_approx(applied_low, MIN_SPLIT_RATIO);
        let rects = tree.compute_rects(1000.0, 400.0, 0.0);
        assert_approx(rects[0].width, 100.0);

        assert!(matches!(
            tree.resize_split(&split_id, f64::NAN),
            Err(LayoutError::InvalidRatio(_))
        ));
        assert_eq!(
            tree.resize_split("split-999", 0.5),
            Err(LayoutError::SplitNotFound("split-999".to_string()))
        );
    }

    #[test]
    fn min_pane_size_is_enforced_across_nested_splits() {
        let mut tree = PaneTree::new("a");
        tree.split_pane("a", "b", SplitDirection::Horizontal, 0.1)
            .unwrap();
        tree.split_pane("b", "c", SplitDirection::Horizontal, 0.1)
            .unwrap();

        // Total width 1000, min_pane_size 200 -> every pane gets at least 200.
        let rects = tree.compute_rects(1000.0, 500.0, 200.0);
        for rect in &rects {
            assert!(
                rect.width >= 200.0 - 1e-6,
                "pane {} width {} < 200",
                rect.pane_id,
                rect.width
            );
        }
        let total_w: f64 = rects.iter().map(|r| r.width).sum();
        assert_approx(total_w, 1000.0);

        // When viewport is smaller than sum of minimums (3 * 200 = 600 > 300),
        // panes scale proportionally to 100 each without negative sizes.
        let cramped = tree.compute_rects(300.0, 500.0, 200.0);
        for rect in &cramped {
            assert_approx(rect.width, 100.0);
        }
    }

    #[test]
    fn directional_focus_navigation_finds_nearest_overlapping_neighbor() {
        // Layout (1000 x 800):
        // +---------+---------------+
        // |         |  top_right    |
        // |  left   +-------+-------+
        // |         | bot_1 | bot_2 |
        // +---------+-------+-------+
        let mut tree = PaneTree::new("left");
        tree.split_pane("left", "top_right", SplitDirection::Horizontal, 0.3)
            .unwrap();
        tree.split_pane("top_right", "bot_1", SplitDirection::Vertical, 0.5)
            .unwrap();
        tree.split_pane("bot_1", "bot_2", SplitDirection::Horizontal, 0.5)
            .unwrap();

        // From bot_1:
        assert_eq!(
            tree.move_focus("bot_1", FocusDirection::Left, 1000.0, 800.0).as_deref(),
            Some("left")
        );
        assert_eq!(
            tree.move_focus("bot_1", FocusDirection::Right, 1000.0, 800.0).as_deref(),
            Some("bot_2")
        );
        assert_eq!(
            tree.move_focus("bot_1", FocusDirection::Up, 1000.0, 800.0).as_deref(),
            Some("top_right")
        );
        assert_eq!(
            tree.move_focus("bot_1", FocusDirection::Down, 1000.0, 800.0),
            None
        );

        // From bot_2:
        assert_eq!(
            tree.move_focus("bot_2", FocusDirection::Left, 1000.0, 800.0).as_deref(),
            Some("bot_1")
        );
        assert_eq!(
            tree.move_focus("bot_2", FocusDirection::Up, 1000.0, 800.0).as_deref(),
            Some("top_right")
        );
        assert_eq!(
            tree.move_focus("bot_2", FocusDirection::Right, 1000.0, 800.0),
            None
        );

        // From left:
        assert_eq!(
            tree.move_focus("left", FocusDirection::Left, 1000.0, 800.0),
            None
        );
        // Right neighbor of left must be either top_right or bot_1 (both touch x=300 and overlap vertically),
        // never bot_2 (which is further right at x=650).
        let right_of_left = tree
            .move_focus("left", FocusDirection::Right, 1000.0, 800.0)
            .unwrap();
        assert!(right_of_left == "top_right" || right_of_left == "bot_1");
    }

    #[test]
    fn duplicate_and_empty_pane_ids_are_rejected() {
        let mut tree = PaneTree::new("main");
        assert_eq!(
            tree.split_pane("main", "", SplitDirection::Horizontal, 0.5),
            Err(LayoutError::EmptyPaneId)
        );
        assert_eq!(
            tree.split_pane("main", "main", SplitDirection::Horizontal, 0.5),
            Err(LayoutError::DuplicatePaneId("main".to_string()))
        );
        assert_eq!(
            tree.split_pane("ghost", "p2", SplitDirection::Horizontal, 0.5),
            Err(LayoutError::PaneNotFound("ghost".to_string()))
        );
    }

    #[test]
    fn pane_tree_roundtrips_through_serde_json() {
        let mut tree = PaneTree::new("editor");
        tree.split_pane("editor", "terminal", SplitDirection::Vertical, 0.7)
            .unwrap();
        let json = serde_json::to_string(&tree).expect("serialize");
        let decoded: PaneTree = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(decoded, tree);
    }
}
