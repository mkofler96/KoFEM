// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The bolts a page around KoFEM hands over in place of their bodies
// (lib/embedMessages): each becomes a kinematic coupling (RBE2) of the holes it
// sits in, so the parts it goes through move there as one rigid piece. It waits
// for the first mesh (lib/waitingGroups).

import { intlTag, tr } from "../i18n/useLocale";
import { boundaryMessages } from "../i18n/messages/boundary";
import { useModelStore } from "../store/modelStore";
import { formatMeasure, type Vec3 } from "./cadFaceProperties";
import { ALL_DOFS } from "./coupling";
import { solidName } from "./regions";
import { facePicks, withRoundFaces } from "./roundFaces";
import { release } from "./solve/rustFailure.js";

/** A bolt from end to end (mm), and half its thread's nominal diameter. */
export interface HostBolt {
  name: string;
  from: Vec3;
  to: Vec3;
  radius: number;
}

/** Couples the holes of every bolt on the open geometry. Throws once all are
 *  in, naming the bolts without a hole and the bodies a bolt goes through
 *  without holding them. */
export async function prepareHostBolts(
  bolts: readonly HostBolt[],
): Promise<void> {
  if (bolts.length === 0) return;
  const holes = await withRoundFaces((round) =>
    bolts.map(({ from, to, radius }) => {
      const found = round.boltHoles(
        Float64Array.from(from),
        Float64Array.from(to),
        radius,
      );
      try {
        const { faces, looseBodies, looseRadii } = found;
        return { faces, looseBodies, looseRadii };
      } finally {
        release(found);
      }
    }),
  );
  const text = tr(boundaryMessages);
  const { prepareCouplingGroup, properties } = useModelStore.getState();
  const unheld: string[] = [];
  const said: string[] = [];
  bolts.forEach(({ name, from, to }, index) => {
    const { faces, looseBodies, looseRadii } = holes[index];
    looseBodies.forEach((body, at) =>
      said.push(
        text.boltTooLoose(
          name,
          solidName(properties, body),
          formatMeasure(2 * looseRadii[at], intlTag()),
        ),
      ),
    );
    if (faces.length > 0)
      prepareCouplingGroup(
        name,
        facePicks(faces),
        from.map((value, i) => (value + to[i]) / 2) as Vec3,
        "kinematic",
        ALL_DOFS,
      );
    else if (looseBodies.length === 0) unheld.push(name);
  });
  if (unheld.length > 0) said.unshift(text.noBoltHole(unheld.join(", ")));
  if (said.length > 0) throw new Error(said.join("; "));
}
