/**
 * Entry point for the task's CHECK command, which targets this `.ts` path
 * (the T56 spec prose names the `.tsx` sibling). The actual assertions live in
 * `sidebar-subjects.test.tsx`; importing it registers the suite with node:test.
 */
import "./sidebar-subjects.test.tsx";
