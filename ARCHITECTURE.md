\# Tomato Live — System Architecture



\## 1. Overview



Tomato Live is a backend system for food-order dispatch and live rider tracking. It uses asynchronous background processing to assign available riders to ready orders and provides real-time tracking updates.



\## 2. Technology Stack



\- \*\*Runtime:\*\* Node.js

\- \*\*Language:\*\* TypeScript

\- \*\*Framework:\*\* Fastify

\- \*\*Database:\*\* PostgreSQL

\- \*\*Cache and Geospatial Operations:\*\* Redis

\- \*\*Job Queue:\*\* BullMQ

\- \*\*Queue Backend:\*\* Redis

\- \*\*Authentication:\*\* JWT

\- \*\*Real-time Communication:\*\* Server-Sent Events (SSE)

\- \*\*API Documentation:\*\* Swagger / OpenAPI



\## 3. High-Level Architecture



```text

&#x20;                Customer / Restaurant / Rider

&#x20;                           |

&#x20;                           v

&#x20;                    Fastify REST API

&#x20;                           |

&#x20;            +--------------+--------------+

&#x20;            |              |              |

&#x20;            v              v              v

&#x20;       Authentication   Order API     Location API

&#x20;            |              |              |

&#x20;            +--------------+--------------+

&#x20;                           |

&#x20;              +------------+------------+

&#x20;              |                         |

&#x20;              v                         v

&#x20;         PostgreSQL                   Redis

&#x20;      Persistent Data          GEO / Location / Pub-Sub

&#x20;              |                         |

&#x20;              |                         v

&#x20;              |                    Tracking Hub

&#x20;              |                         |

&#x20;              |                         v

&#x20;              |                    SSE Gateway

&#x20;              |                         |

&#x20;              |                         v

&#x20;              |                      Customer

&#x20;              |

&#x20;              v

&#x20;       Dispatch Service

&#x20;              |

&#x20;              v

&#x20;         BullMQ Queue

&#x20;              |

&#x20;              v

&#x20;      Background Worker

&#x20;              |

&#x20;              v

&#x20;      Rider Assignment

```



\## 4. Core Components



\### API Layer



Fastify handles incoming HTTP requests and exposes REST endpoints for orders, riders, locations, authentication, tracking, and evaluation.



\### PostgreSQL



PostgreSQL stores persistent application data, including users, orders, rider information, and dispatch-related records.



\### Redis Location Store



Redis provides geospatial operations for finding nearby riders. It also maintains rider activity information and publishes location updates through Pub/Sub.



\### Dispatch Service



The dispatch service handles rider selection, order assignment, offer management, rider capacity checks, offer expiry, and dispatch retries.



\### BullMQ Background Worker



BullMQ processes dispatch jobs asynchronously. The worker handles dispatch, offer expiry, and periodic sweeping without performing the complete dispatch workflow inside the HTTP request.



\### Real-Time Tracking



Rider location updates are published through Redis Pub/Sub. The tracking hub forwards relevant updates to connected clients through Server-Sent Events.



\## 5. Main Request Flows



\### Order Dispatch Flow



1\. A restaurant marks an order as READY.

2\. The API triggers an asynchronous dispatch job.

3\. BullMQ places the job in the dispatch queue.

4\. A background worker processes the job.

5\. The dispatch service searches for an eligible nearby rider.

6\. An offer is created while enforcing assignment and capacity constraints.

7\. The rider can accept or decline the offer.

8\. Expired offers can be retried through background processing.



\### Live Location Flow



1\. A rider sends location updates.

2\. The location service updates Redis geospatial data.

3\. Redis publishes the location update.

4\. The tracking hub receives the update.

5\. Connected customers receive updates through SSE.



\## 6. Reliability and Concurrency



The system uses the following mechanisms:



\- Idempotency for order creation.

\- Database locking for concurrent dispatch operations.

\- Active-offer constraints to prevent multiple active offers for the same order.

\- Rider capacity checks before assignment.

\- Offer expiry and retry handling.

\- Background jobs for asynchronous dispatch and periodic sweeping.



\## 7. API Documentation



Interactive API documentation is available through the Swagger endpoint:



`/docs`



The health-check endpoint is:



`/health`



\## 8. Project Structure



The backend is organized into modules for:



\- Authentication

\- Orders

\- Dispatch

\- Rider locations

\- Tracking

\- Evaluation



Application configuration, database connectivity, Redis connectivity, queue management, and worker startup are maintained in separate modules.

