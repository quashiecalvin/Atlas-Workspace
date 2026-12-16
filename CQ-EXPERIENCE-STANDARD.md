# CQ Experience Standard (CQES)

**Version 1.0 | Calvin Quashie**

These standards apply to all new projects, redesigns, components and feature implementations.

## 01. Visual precision
- Maintain a consistent spacing system.
- Never allow elements to touch unintentionally.
- Ensure sufficient internal padding around interactive elements.
- Dropdown chevrons must have adequate right-side spacing. Never leave them against the border.
- Maintain consistent border radii, icon sizes, alignment and component dimensions.
- Avoid excessive whitespace that serves no purpose.
- Establish a clear visual hierarchy.
- Never accept unintended clipping, overflow or overlapping elements.

## 02. Usability and intuition
- Affordance and intuitiveness are non-negotiable.
- Users should understand what an element does before interacting with it.
- Interactive elements must look interactive.
- Use familiar interaction patterns unless an alternative demonstrably improves the experience.
- Make primary actions easy to identify.
- Minimise unnecessary steps and cognitive effort.
- Provide clear feedback after every meaningful action.
- Do not rely on tutorials to compensate for poor design.

## 03. Onboarding and discoverability
- Provide optional onboarding for complex applications.
- Show, don’t just tell: anchor feature explanations to the actual interface elements.
- Minimise cognitive load and introduce one concept at a time.
- Never require users to memorise instructions for later.
- Keep onboarding optional, accessible and replayable.
- Use contextual guidance when introducing unfamiliar features.
- Allow users to skip, dismiss and replay tutorials.
- Remember onboarding preferences without requiring authentication unnecessarily.
- Make empty states informative and actionable.
- Provide helpful tooltips for ambiguous controls.
- Avoid overwhelming users with information.

## 04. Language and communication
- No em dashes in user-facing copy.
- Use plain, natural language.
- Avoid unnecessary technical jargon.
- Keep labels concise but meaningful.
- Error messages must explain what happened and what the user can do next.
- Maintain a consistent tone throughout the application.
- Never use misleading labels or fabricated information.

## 05. Responsive design
- Design intentionally for mobile, tablet and desktop.
- Do not simply shrink desktop interfaces to fit smaller screens.
- Avoid unnecessary fixed widths.
- Ensure touch controls are comfortably sized.
- Verify typography, spacing, navigation and content hierarchy at every supported screen size.
- Test intermediate viewport widths, not just standard breakpoints.
- Ensure layouts remain usable with long content and browser zoom.

## 06. Motion and interaction
- Animations must serve a purpose or meaningfully enhance the experience.
- Motion should feel smooth, natural and responsive.
- Where appropriate, use genuine magnetic interactions, perspective-based 3D tilt, spring animations and cursor spotlights.
- Never sacrifice usability for visual effects.
- Respect reduced-motion preferences.
- Avoid distracting, excessive or repetitive animations.
- Sound must be optional and off by default.

## 07. Accessibility
- Target WCAG 2.2 AA compliance.
- Support keyboard navigation throughout the application.
- Provide clearly visible focus indicators.
- Maintain sufficient colour contrast.
- Use semantic HTML and accessible component patterns.
- Never communicate important information through colour alone.
- Provide accessible alternatives to complex visualisations.
- Ensure dialogs and overlays manage focus correctly.

## 08. Interface states
Every applicable feature must account for default, hover, focus, active, loading, empty, success, error, disabled, and offline or unavailable states. A feature is incomplete if only its ideal scenario is designed.

## 09. Data and user trust
- Never silently delete or overwrite user data.
- Provide confirmation or undo for destructive actions.
- Protect sensitive information.
- Never expose private API credentials.
- Clearly distinguish real data from demonstrations.
- Preserve user preferences where appropriate.
- Communicate system limitations honestly.
- Do not introduce unnecessary authentication, permissions or data collection.

## 10. Performance and engineering
- Reuse shared components and design tokens.
- Avoid unnecessary dependencies and duplicated logic.
- Optimise assets and rendering performance.
- Prevent unexpected layout shifts.
- Provide graceful fallbacks for unsupported capabilities.
- Maintain understandable, extensible code.
- Do not compromise the experience merely to achieve a benchmark score.

## 11. Final quality assurance
- Inspect the actual running application.
- Review every major screen and workflow.
- Test all supported themes.
- Test realistic, empty, unusually long and high-volume content.
- Verify mouse, keyboard and touch interactions.
- Check spacing, alignment, clipping, overflow and component consistency.
- Conduct functional, accessibility and visual regression testing.
- Verify unfamiliar users can complete primary workflows without assistance.
- Document unresolved issues honestly.

## Definition of done
A feature is complete only when it is functionally correct, visually refined, intuitive, accessible, responsive, performant, tested in the actual application, and approved through manual experience review.

**Core principle: Make complexity invisible, make interactions intuitive, and make every detail intentional.**
