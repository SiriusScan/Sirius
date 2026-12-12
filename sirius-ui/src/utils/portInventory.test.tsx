import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenPortsCell } from "~/components/EnvironmentDataTableColumns";
import type { EnvironmentTableData } from "~/server/api/routers/host";
import {
  isOpenPortState,
  mergePortSources,
  onlyOpen,
  openPorts,
  serviceNamesByPort,
} from "~/utils/portInventory";

// Offline fixtures shaped like stored API responses. No network access.

// GET host/ — one row per (port, protocol, source) with per-host state.
const listPorts = [
  { number: 443, protocol: "tcp", state: "open" },
  { number: 22, protocol: "tcp", state: "open" },
  { number: 22, protocol: "tcp", state: "open" }, // second source, same port
  { number: 53, protocol: "udp", state: "open" },
  { number: 53, protocol: "tcp", state: "closed" },
  { number: 8080, protocol: "tcp", state: "filtered" },
  { number: 161, protocol: "udp", state: "open|filtered" },
  { number: 3389, protocol: "tcp", state: "unknown" },
  { number: 25, protocol: "TCP", state: " Open " },
  { number: 0, protocol: "tcp", state: "open" }, // invalid stored number
];

// GET host/{ip}/sources — port_sources and vulnerability_sources.
const portSources = [
  { Number: 22, Protocol: "tcp", State: "open", source: "nmap" },
  { Number: 22, Protocol: "tcp", State: "filtered", source: "rustscan" },
  { Number: 22, Protocol: "tcp", State: "open", source: "rustscan" },
  { Number: 53, Protocol: "udp", State: "open", source: "nmap" },
  { Number: 53, Protocol: "tcp", State: "closed", source: "nmap" },
  { Number: 80, Protocol: "tcp", State: "closed", source: "nmap" },
  { Number: 80, Protocol: "tcp", State: "open", source: "agent" },
  { Number: 3306, Protocol: "tcp", State: "", source: "manual" },
  { Number: 8443, Protocol: "tcp", State: "filtered", source: "nmap" },
];

const vulnerabilitySources = [
  { port: 22, service_info: "ssh OpenSSH 8.9p1", last_seen: "2026-11-20T00:00:00Z" },
  { port: 22, service_info: "ssh", last_seen: "2026-11-01T00:00:00Z" },
  { port: 80, service_info: "  ", last_seen: "2026-11-20T00:00:00Z" },
  { port: 70000, service_info: "bogus", last_seen: "2026-11-20T00:00:00Z" },
  { service_info: "no port recorded" },
];

test("only the open state counts as open", () => {
  assert.equal(isOpenPortState("open"), true);
  assert.equal(isOpenPortState(" OPEN "), true);
  for (const state of ["closed", "filtered", "open|filtered", "unknown", "", null, undefined]) {
    assert.equal(isOpenPortState(state), false, String(state));
  }
});

test("host list ports are deduplicated by number and protocol, open only, sorted", () => {
  assert.deepEqual(openPorts(listPorts), [
    { number: 22, protocol: "tcp", state: "open" },
    { number: 25, protocol: "tcp", state: "open" },
    { number: 53, protocol: "udp", state: "open" },
    { number: 443, protocol: "tcp", state: "open" },
  ]);
  assert.deepEqual(openPorts(null), []);
  assert.deepEqual(openPorts(undefined), []);
  assert.deepEqual(openPorts([{ number: 80, protocol: "", state: "open" }]), [
    { number: 80, protocol: "tcp", state: "open" },
  ]);
});

test("service names come from stored findings, newest per port", () => {
  const names = serviceNamesByPort(vulnerabilitySources);
  assert.deepEqual([...names], [[22, "ssh OpenSSH 8.9p1"]]);
});

test("host page ports merge sources, keep every state, and attach service names", () => {
  const ports = mergePortSources(portSources, vulnerabilitySources);
  assert.deepEqual(ports, [
    {
      number: 22,
      protocol: "tcp",
      state: "open",
      sources: ["nmap", "rustscan"],
      service: { name: "ssh OpenSSH 8.9p1" },
    },
    { number: 53, protocol: "tcp", state: "closed", sources: ["nmap"], service: undefined },
    { number: 53, protocol: "udp", state: "open", sources: ["nmap"], service: undefined },
    { number: 80, protocol: "tcp", state: "open", sources: ["nmap", "agent"], service: undefined },
    { number: 3306, protocol: "tcp", state: "unknown", sources: ["manual"], service: undefined },
    { number: 8443, protocol: "tcp", state: "filtered", sources: ["nmap"], service: undefined },
  ]);
  assert.deepEqual(
    onlyOpen(ports).map((p) => `${p.number}/${p.protocol}`),
    ["22/tcp", "53/udp", "80/tcp"],
  );
  assert.deepEqual(mergePortSources(null, null), []);
});

function host(ports: EnvironmentTableData["ports"]): EnvironmentTableData {
  return {
    hid: "fixture-host",
    hostname: "fixture.example",
    ip: "203.0.113.10",
    os: "linux",
    vulnerabilityCount: 0,
    groups: [],
    tags: [],
    vulnerabilities: [],
    ports,
  };
}

test("Environment Open Ports cell counts and shows only open ports", () => {
  const html = renderToStaticMarkup(
    <OpenPortsCell host={host(listPorts as EnvironmentTableData["ports"])} />,
  );
  assert.match(html, />4</);
  assert.match(html, />22</);
  assert.match(html, />25</);
  assert.match(html, />53</);
  assert.match(html, /\+1/);
  assert.doesNotMatch(html, />8080</);
  assert.doesNotMatch(html, />3389</);
});

test("Environment Open Ports cell shows a dash without open ports", () => {
  const closedOnly = [{ number: 80, protocol: "tcp", state: "closed" }];
  for (const ports of [undefined, [], closedOnly]) {
    const html = renderToStaticMarkup(<OpenPortsCell host={host(ports)} />);
    assert.match(html, /—/);
  }
});

test("stored services stay with their protocol and override legacy hints", () => {
  const ports = mergePortSources([
    { Number: 53, Protocol: "tcp", State: "open", service_name: "fixture", service_version: "2" },
    { Number: 53, Protocol: "udp", State: "open" },
  ], [{ port: 53, service_info: "ambiguous" }]);
  assert.deepEqual(ports[0]?.service, { name: "fixture", version: "2" });
  assert.equal(ports[1]?.service, undefined);
});

test("Environment retains the stored service across duplicate sources", () => {
  const port = { number: 80, protocol: "tcp", state: "open" };
  const ports = openPorts([{ ...port, service_name: "http", service_version: "1" }, port]);
  const html = renderToStaticMarkup(<OpenPortsCell host={host(ports)} />);
  assert.match(html, /title="80\/tcp http 1"/);
});
