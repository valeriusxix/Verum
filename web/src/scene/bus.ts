/**
 * Tiny shared state between the landing motion (GSAP ScrollTrigger) and the WebGL scene, so
 * neither imports the other: camera keyframe progress (0 = wide, 1 = Sieve, 2 = top-down). Plain module state, read by the scene every frame.
 */
export const sceneBus = {
  progress: 0,
};
