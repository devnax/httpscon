import React from "react";
import router from "./client";

const page = () => {
  return (
    <div>
      <button
        onClick={async () => {
          const value = await router.post("/example", {
            body: {
              name: "nax",
            },
          });
          console.log(value);
        }}
      >
        Click me
      </button>
    </div>
  );
};

export default page;
