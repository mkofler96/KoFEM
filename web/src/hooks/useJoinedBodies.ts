// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../store/modelStore";
import { tiedBodies } from "../lib/tie";
import { beamCoupledBodies } from "../lib/beamReference";
import { contactBodies } from "../lib/contact";

// The regions each of the model's ties joins (tiedBodies), for the bodies a
// tie holds together: the tree and the Body panel do not call them unbonded
// (KOF-627). A coupling at a beam node holds the beam to the surface it grips
// the same way (KOF-658), and a contact the bodies it acts on (KOF-664).
export function useJoinedBodies(): number[][] {
  const tieGroups = useModelStore((s) => s.tieGroups);
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const contactGroups = useModelStore((s) => s.contactGroups);
  const generalContact = useModelStore((s) => s.generalContact);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  return useMemo(
    () => [
      ...tiedBodies(tieGroups, elements),
      ...beamCoupledBodies(couplingGroups, elements),
      ...contactBodies(contactGroups, generalContact, elements, properties),
    ],
    [
      tieGroups,
      couplingGroups,
      contactGroups,
      generalContact,
      elements,
      properties,
    ],
  );
}
