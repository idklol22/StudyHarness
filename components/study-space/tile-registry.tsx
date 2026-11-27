"use client";

/**
 * T127 — the tile component registry and the StudySpace React context.
 *
 * The registry is a module-level map keyed by TileKind. Later lanes register
 * their real renderers at MODULE load (never during render) and, by the
 * last-registration-wins rule, replace the shared placeholders. The shell
 * supplies the StudySpaceApi value; `useStudySpace()` is the single way a
 * renderer reads it.
 */
import { createContext, useContext } from "react";
import type { ComponentType, ReactNode } from "react";
import {
	isTileKind,
	type StudySpaceApi,
	type TileComponentProps,
	type TileKind,
} from "@/src/core";

const registry = new Map<TileKind, ComponentType<TileComponentProps>>();

/** Register (or replace) the renderer for a kind. Call at module load, never during render. */
export function registerTileKind(kind: TileKind, Component: ComponentType<TileComponentProps>): void {
	if (!isTileKind(kind)) throw new Error(`Unknown tile kind: ${String(kind)}`);
	registry.set(kind, Component);
}

/** The renderer currently registered for a kind, if any. */
export function tileComponent(kind: TileKind): ComponentType<TileComponentProps> | undefined {
	return registry.get(kind);
}

/** Kinds that currently have a renderer, in registration order. */
export function registeredTileKinds(): TileKind[] {
	return [...registry.keys()];
}

const StudySpaceContext = createContext<StudySpaceApi | null>(null);

/** Publish the StudySpaceApi supplied by the shell (T125) to every tile renderer. */
export function StudySpaceProvider({ value, children }: { value: StudySpaceApi; children: ReactNode }) {
	return <StudySpaceContext.Provider value={value}>{children}</StudySpaceContext.Provider>;
}

/** Read the StudySpaceApi. Throws outside a StudySpaceProvider (like useSidebar). */
export function useStudySpace(): StudySpaceApi {
	const value = useContext(StudySpaceContext);
	if (!value) throw new Error("useStudySpace must be used within a StudySpaceProvider.");
	return value;
}
